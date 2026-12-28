/**
 * @module billing/pin-store
 * The Postgres side of pins, the daily charge and grace. The rules live in `pins.ts`, `charge.ts` and
 * `daily-charge.ts`; this file only reads and writes the tables. Each write that must not happen twice (a day's
 * charge, a pin) is one transaction or one unique key.
 */
import { and, asc, eq, isNotNull, sql } from 'drizzle-orm'
import type { DrizzleDB } from '../db/drizzle'
import * as s from '../db/schema'
import type { ContractKey, OwnedPin, PinStore, UsageRow } from './pins'

/** One day's charge for one account, written once. */
export type DailyChargeRow = {
  walletAddress: string
  day: string
  contractsPinned: number
  itemsStored: number
  bytesStored: number
  amountChargedMicroDollars: number
  now: Date
}

/**
 * The production pin store on the shared database handle. The handle loads on first use.
 *
 * @returns The store the pin routes read and write.
 */
export const getProductionPinStore = async () => createPostgresPinStore((await import('../db/drizzle')).getDrizzle())

/**
 * Unpins a contract through the item store, which demotes its stored items to the hot rule.
 *
 * @param key The contract to release.
 */
export const releaseProductionPin = async (key: ContractKey): Promise<void> => {
  const { itemStore } = await import('../item-image/item-store')
  await itemStore().unpinContract(key)
}

/**
 * Builds the pin, charge and grace store on a Drizzle database handle.
 *
 * @param db The database handle the server already uses.
 * @returns The store the pin routes and the daily charge use.
 */
export const createPostgresPinStore = (db: DrizzleDB) => {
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
          pinnedAt: row.pinnedAt,
          ...(await storageOf(row)),
        })),
      )
    },
    insertOwnedPin: async ({ chainId, contract, walletAddress, standard, now }) =>
      db.transaction(async (tx) => {
        const inserted = await tx
          .insert(s.itemPinnedContract)
          .values({ chainId, contract, ownerId: walletAddress, standard, pinnedAt: now })
          .onConflictDoNothing({ target: [s.itemPinnedContract.chainId, s.itemPinnedContract.contract] })
          .returning({ contract: s.itemPinnedContract.contract })
        if (inserted.length === 0) return false
        // Stored hot items of the contract become pinned, so eviction can no longer reach them.
        await tx
          .update(s.itemImage)
          .set({ reason: 'pinned' })
          .where(and(eq(s.itemImage.chainId, chainId), eq(s.itemImage.contract, contract)))
        return true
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
    /**
     * Writes one account's charge for one day and its ledger row, in one transaction. False when that day was
     * already charged, so a second run on the same day charges nothing.
     */
    recordDailyCharge: async (row: DailyChargeRow): Promise<boolean> =>
      db.transaction(async (tx) => {
        const inserted = await tx
          .insert(s.usageDaily)
          .values({
            walletAddress: row.walletAddress,
            day: row.day,
            contractsPinned: row.contractsPinned,
            itemsStored: row.itemsStored,
            bytesStored: row.bytesStored,
            amountChargedMicroDollars: row.amountChargedMicroDollars,
          })
          .onConflictDoNothing({ target: [s.usageDaily.walletAddress, s.usageDaily.day] })
          .returning({ day: s.usageDaily.day })
        if (inserted.length === 0) return false
        await tx.insert(s.creditLedger).values({
          walletAddress: row.walletAddress,
          kind: 'charge',
          amountMicroDollars: -row.amountChargedMicroDollars,
          chain: null,
          transactionHash: null,
        })
        return true
      }),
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
