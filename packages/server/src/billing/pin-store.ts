/**
 * @module billing/pin-store
 * The Postgres side of pins, the daily charge and grace. The rules live in `pins.ts`, `charge.ts` and
 * `daily-charge.ts`; this file only reads and writes the tables. Each write that must not happen twice (a pin's
 * first day, a pin's day) is one transaction with one unique key, and a pin is never charged twice in one UTC day.
 */
import { and, asc, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import config from '../../config'
import type { DrizzleDB } from '../db/drizzle'
import * as s from '../db/schema'
import { utcDay } from './charge'
import {
  chooseRowsWithinSlot,
  type ContractKey,
  type OwnedContractKey,
  type OwnedPin,
  type PinInsertOutcome,
  type PinStore,
  type SlotCaps,
  type UsageRow,
} from './pins'

/** One pinned contract's charge for one UTC day. The day's amount is written once, with its ledger row. */
export type PinDayCharge = ContractKey & { walletAddress: string; day: string; amountChargedMicroDollars: number }

/** An account's usage figures for one UTC day, as the daily run reads them. */
export type UsageSnapshotRow = {
  walletAddress: string
  day: string
  contractsPinned: number
  itemsStored: number
  bytesStored: number
}

/** A transaction on the shared database handle. */
type Transaction = Parameters<Parameters<DrizzleDB['transaction']>[0]>[0]

/**
 * The production pin store on the shared database handle. The handle loads on first use.
 *
 * @returns The store the pin routes read and write.
 */
export const getProductionPinStore = async () =>
  createPostgresPinStore((await import('../db/drizzle')).getDrizzle(), {
    itemCap: config.billing.slotItemCap,
    byteCap: config.billing.slotByteCap,
  })

/**
 * Releases a pin of one account through the item store, which demotes its stored items to the hot rule.
 *
 * @param key The contract and the account that owns it.
 * @returns True when the pin was this account's and was released.
 */
export const releaseProductionPin = async (key: OwnedContractKey): Promise<boolean> => {
  const { itemStore } = await import('../item-image/item-store')
  return itemStore().releaseOwnedPin({ chainId: key.chainId, contract: key.contract, ownerId: key.walletAddress })
}

/**
 * Builds the pin, charge and grace store on a Drizzle database handle.
 *
 * @param db The database handle the server already uses.
 * @param slotCaps The most items and bytes one owned pin's contract may store; a new pin takes over hot pictures
 *   only within them.
 * @returns The store the pin routes and the daily charge use.
 */
export const createPostgresPinStore = (db: DrizzleDB, slotCaps: SlotCaps) => {
  /** Items and bytes one pinned contract stores now, counted from the item table. */
  const storageOf = async ({
    chainId,
    contract,
  }: ContractKey): Promise<{ itemsStored: number; bytesStored: number }> => {
    const rows = await db
      .select({
        items: sql<string>`count(*)`,
        bytes: sql<string>`coalesce(sum(${s.itemImage.byteSize}), 0)`,
      })
      .from(s.itemImage)
      .where(and(eq(s.itemImage.chainId, chainId), eq(s.itemImage.contract, contract)))
    return { itemsStored: Number(rows[0]?.items ?? 0), bytesStored: Number(rows[0]?.bytes ?? 0) }
  }

  /**
   * Charges one pin for one UTC day inside a transaction. The day's key is written first, so a second charge for the
   * same pin and day finds it and writes nothing: no ledger row and no added amount.
   */
  const chargePinDay = async (tx: Transaction, charge: PinDayCharge): Promise<boolean> => {
    const inserted = await tx
      .insert(s.pinDailyCharge)
      .values({
        walletAddress: charge.walletAddress,
        chainId: charge.chainId,
        contract: charge.contract,
        day: charge.day,
        amountChargedMicroDollars: charge.amountChargedMicroDollars,
      })
      .onConflictDoNothing({
        target: [
          s.pinDailyCharge.walletAddress,
          s.pinDailyCharge.chainId,
          s.pinDailyCharge.contract,
          s.pinDailyCharge.day,
        ],
      })
      .returning({ day: s.pinDailyCharge.day })
    if (inserted.length === 0) return false
    await tx.insert(s.creditLedger).values({
      walletAddress: charge.walletAddress,
      kind: 'charge',
      amountMicroDollars: -charge.amountChargedMicroDollars,
      chain: null,
      transactionHash: null,
    })
    await tx
      .insert(s.usageDaily)
      .values({
        walletAddress: charge.walletAddress,
        day: charge.day,
        amountChargedMicroDollars: charge.amountChargedMicroDollars,
      })
      .onConflictDoUpdate({
        target: [s.usageDaily.walletAddress, s.usageDaily.day],
        set: {
          amountChargedMicroDollars: sql`${s.usageDaily.amountChargedMicroDollars} + ${charge.amountChargedMicroDollars}`,
        },
      })
    return true
  }

  const pinStore: PinStore = {
    findPinOwner: async ({ chainId, contract }) => {
      const rows = await db
        .select({ ownerId: s.itemPinnedContract.ownerId })
        .from(s.itemPinnedContract)
        .where(and(eq(s.itemPinnedContract.chainId, chainId), eq(s.itemPinnedContract.contract, contract)))
        .limit(1)
      return rows.length === 0 ? undefined : rows[0].ownerId
    },
    listOwnedPins: async (walletAddress) => {
      const rows = await db
        .select()
        .from(s.itemPinnedContract)
        .where(eq(s.itemPinnedContract.ownerId, walletAddress))
        .orderBy(asc(s.itemPinnedContract.pinnedAt))
      return Promise.all(
        rows.map(async (row): Promise<OwnedPin> => ({
          chainId: row.chainId,
          contract: row.contract,
          standard: row.standard,
          name: row.name,
          pinnedAt: row.pinnedAt,
          ...(await storageOf(row)),
        })),
      )
    },
    insertOwnedPin: async ({
      chainId,
      contract,
      walletAddress,
      standard,
      name,
      now,
      dailyMicroDollars,
    }): Promise<PinInsertOutcome> =>
      db.transaction(async (tx) => {
        // Locking the account row makes two pin requests of one account run one after the other.
        await tx
          .select({ walletAddress: s.account.walletAddress })
          .from(s.account)
          .where(eq(s.account.walletAddress, walletAddress))
          .for('update')
        const [existing] = await tx
          .select({ contract: s.itemPinnedContract.contract })
          .from(s.itemPinnedContract)
          .where(and(eq(s.itemPinnedContract.chainId, chainId), eq(s.itemPinnedContract.contract, contract)))
          .limit(1)
        if (existing !== undefined) return 'already-pinned'
        const [owned] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(s.itemPinnedContract)
          .where(eq(s.itemPinnedContract.ownerId, walletAddress))
        const [balance] = await tx
          .select({ total: sql<string>`coalesce(sum(${s.creditLedger.amountMicroDollars}), 0)::text` })
          .from(s.creditLedger)
          .where(eq(s.creditLedger.walletAddress, walletAddress))
        if (Number(balance.total) < dailyMicroDollars * (owned.count + 1)) return 'insufficient-credit'
        const inserted = await tx
          .insert(s.itemPinnedContract)
          .values({ chainId, contract, ownerId: walletAddress, standard, name, pinnedAt: now })
          .onConflictDoNothing({ target: [s.itemPinnedContract.chainId, s.itemPinnedContract.contract] })
          .returning({ contract: s.itemPinnedContract.contract })
        if (inserted.length === 0) return 'already-pinned'
        // Stored hot items become pinned, most recently requested first, while both slot caps hold. The rest stay hot.
        const hot = await tx
          .select({ tokenNumber: s.itemImage.tokenNumber, byteSize: s.itemImage.byteSize })
          .from(s.itemImage)
          .where(
            and(eq(s.itemImage.chainId, chainId), eq(s.itemImage.contract, contract), eq(s.itemImage.reason, 'hot')),
          )
          .orderBy(desc(s.itemImage.lastRequestedAt))
        const chosen = chooseRowsWithinSlot(hot, slotCaps)
        if (chosen.length > 0) {
          await tx
            .update(s.itemImage)
            .set({ reason: 'pinned' })
            .where(
              and(
                eq(s.itemImage.chainId, chainId),
                eq(s.itemImage.contract, contract),
                inArray(
                  s.itemImage.tokenNumber,
                  chosen.map((row) => row.tokenNumber),
                ),
              ),
            )
        }
        await chargePinDay(tx, {
          walletAddress,
          chainId,
          contract,
          day: utcDay(now),
          amountChargedMicroDollars: dailyMicroDollars,
        })
        return 'created'
      }),
  }

  return {
    ...pinStore,
    /** Wallets that own at least one pin: the accounts a daily charge looks at. */
    listAccountsWithPins: async (): Promise<string[]> => {
      const rows = await db
        .selectDistinct({ ownerId: s.itemPinnedContract.ownerId })
        .from(s.itemPinnedContract)
        .where(isNotNull(s.itemPinnedContract.ownerId))
      return rows.flatMap((row) => (row.ownerId === null ? [] : [row.ownerId]))
    },
    /** Wallets with a recorded grace start: the accounts whose grace may need clearing or releasing. */
    listAccountsInGrace: async (): Promise<string[]> => {
      const rows = await db
        .select({ walletAddress: s.account.walletAddress })
        .from(s.account)
        .where(isNotNull(s.account.graceStartedAt))
      return rows.map((row) => row.walletAddress)
    },
    /** Charges one pin for one UTC day, once. True only for the call that charged it. */
    recordPinCharge: async (charge: PinDayCharge): Promise<boolean> => db.transaction((tx) => chargePinDay(tx, charge)),
    /** Writes an account's usage figures for one day. The charged amount is left as the charges wrote it. */
    recordUsageSnapshot: async (row: UsageSnapshotRow): Promise<void> => {
      await db
        .insert(s.usageDaily)
        .values(row)
        .onConflictDoUpdate({
          target: [s.usageDaily.walletAddress, s.usageDaily.day],
          set: {
            contractsPinned: row.contractsPinned,
            itemsStored: row.itemsStored,
            bytesStored: row.bytesStored,
          },
        })
    },
    readGraceStartedAt: async (walletAddress: string): Promise<Date | null> => {
      const rows = await db
        .select({ graceStartedAt: s.account.graceStartedAt })
        .from(s.account)
        .where(eq(s.account.walletAddress, walletAddress))
        .limit(1)
      return rows[0]?.graceStartedAt ?? null
    },
    writeGraceStartedAt: async (walletAddress: string, graceStartedAt: Date | null): Promise<void> => {
      await db.update(s.account).set({ graceStartedAt }).where(eq(s.account.walletAddress, walletAddress))
    },
    /** One account's stored usage from a UTC day onward, oldest first. */
    listUsageDaily: async (walletAddress: string, fromDay: string): Promise<UsageRow[]> =>
      db
        .select({
          day: s.usageDaily.day,
          amountChargedMicroDollars: s.usageDaily.amountChargedMicroDollars,
          contractsPinned: s.usageDaily.contractsPinned,
          itemsStored: s.usageDaily.itemsStored,
          bytesStored: s.usageDaily.bytesStored,
        })
        .from(s.usageDaily)
        .where(and(eq(s.usageDaily.walletAddress, walletAddress), sql`${s.usageDaily.day} >= ${fromDay}`))
        .orderBy(asc(s.usageDaily.day)),
  }
}
