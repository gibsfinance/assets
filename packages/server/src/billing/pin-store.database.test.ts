import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { and, eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DrizzleDB } from '../db/drizzle'
import * as schema from '../db/schema'
import type { BlobStore } from '../image-store'
import { createItemStore, type ItemStoreSettings } from '../item-image/item-store'
import { dailyContractCostMicroDollars } from './charge'
import { runDailyCharge } from './daily-charge'
import { createPostgresPinStore } from './pin-store'
import { createPostgresBillingStore } from './postgres-store'
import { deleteOwnedPin, type ContractKey } from './pins'

/**
 * Pins and the daily charge against a real Postgres database. Skipped unless `BILLING_TEST_DATABASE_URL` names an
 * empty database, so the ordinary test run needs no Docker. Run it on its own fresh database:
 *
 *   docker run -d --rm --name gib-billing-test4 -e POSTGRES_PASSWORD=test -p 54332:5432 postgres:16
 *   BILLING_TEST_DATABASE_URL=postgres://postgres:test@localhost:54332/<fresh database> \
 *     yarn workspace server run vitest run src/billing/pin-store.database.test.ts
 */

const databaseUrl = process.env.BILLING_TEST_DATABASE_URL
const here = path.dirname(fileURLToPath(import.meta.url))
const migrationsFolder = path.join(here, '..', '..', 'drizzle')
const DAY_MS = 24 * 60 * 60 * 1000
const OWNER = '0x00000000000000000000000000000000000000a1'
const OTHER = '0x00000000000000000000000000000000000000b2'
const T0 = new Date('2026-12-01T06:00:00.000Z')
const DAILY = dailyContractCostMicroDollars({ slotMonthlyDollars: 10, now: T0 })
const CAPS = { itemCap: 10, byteCap: 1_000_000 }
const SETTINGS: ItemStoreSettings = {
  hotRequestThreshold: 1,
  hotWindowMs: 60_000,
  hotMaxItems: 100,
  hotMaxBytes: 1_000_000,
  pinnedMaxItems: 100,
  slotItemCap: CAPS.itemCap,
  slotByteCap: CAPS.byteCap,
  touchIntervalMs: 0,
}
const NO_BLOBS = {} as BlobStore

describe.skipIf(!databaseUrl)('pins and the daily charge on Postgres', () => {
  let db: DrizzleDB
  let close: () => Promise<void>
  let fundings = 0

  /** Adds a top-up to an account's ledger. Each call uses a new transaction hash. */
  const fund = async (walletAddress: string, amountMicroDollars: number) => {
    fundings += 1
    await createPostgresBillingStore(db).insertLedgerRow({
      walletAddress,
      kind: 'top-up',
      amountMicroDollars,
      chain: 'base',
      transactionHash: `0xfund${fundings}`,
    })
  }

  beforeAll(async () => {
    const handle = drizzle({ connection: { connectionString: databaseUrl as string }, schema, casing: 'snake_case' })
    await migrate(handle, { migrationsFolder })
    db = handle as unknown as DrizzleDB
    sharedDatabase = db
    // Pins name an owner, and the owner row must exist (the charge writes against it).
    const billing = createPostgresBillingStore(db)
    await billing.ensureAccount(OWNER)
    await billing.ensureAccount(OTHER)
    close = () => handle.$client.end()
  })

  afterAll(async () => {
    await close?.()
  })

  it('pins a contract once, and a second pin of the same contract changes nothing', async () => {
    await fund(OWNER, DAILY * 4)
    const store = createPostgresPinStore(db, CAPS)
    const key = { chainId: 84532, contract: '0x00000000000000000000000000000000000000d1' }
    const input = { walletAddress: OWNER, standard: 'erc721', name: null, now: T0, dailyMicroDollars: DAILY }
    expect(await store.insertOwnedPin({ ...key, ...input })).toBe('created')
    expect(await store.insertOwnedPin({ ...key, ...input, walletAddress: OTHER })).toBe('already-pinned')
    expect(await store.findPinOwner(key)).toBe(OWNER)
    expect(
      await store.findPinOwner({ chainId: 84532, contract: '0x0000000000000000000000000000000000000f00' }),
    ).toBeUndefined()
  })

  it('refuses a pin when the balance covers one day but not one day for every pin owned', async () => {
    const wallet = '0x00000000000000000000000000000000000000f1'
    await createPostgresBillingStore(db).ensureAccount(wallet)
    await fund(wallet, DAILY)
    const store = createPostgresPinStore(db, CAPS)
    const input = { walletAddress: wallet, standard: 'erc721', name: null, now: T0, dailyMicroDollars: DAILY }
    expect(
      await store.insertOwnedPin({ ...input, chainId: 84532, contract: '0x00000000000000000000000000000000000000e1' }),
    ).toBe('created')
    expect(
      await store.insertOwnedPin({ ...input, chainId: 84532, contract: '0x00000000000000000000000000000000000000e2' }),
    ).toBe('insufficient-credit')
    expect((await store.listOwnedPins(wallet)).map((pin) => pin.contract)).toEqual([
      '0x00000000000000000000000000000000000000e1',
    ])
  })

  it('answers one success when two parallel pin requests stand at the boundary', async () => {
    const wallet = '0x00000000000000000000000000000000000000f2'
    await createPostgresBillingStore(db).ensureAccount(wallet)
    await fund(wallet, DAILY)
    const store = createPostgresPinStore(db, CAPS)
    const input = { walletAddress: wallet, standard: 'erc721', name: null, now: T0, dailyMicroDollars: DAILY }
    const outcomes = await Promise.all([
      store.insertOwnedPin({ ...input, chainId: 84532, contract: '0x00000000000000000000000000000000000000a1' }),
      store.insertOwnedPin({ ...input, chainId: 84532, contract: '0x00000000000000000000000000000000000000a2' }),
    ])
    expect(outcomes.filter((outcome) => outcome === 'created')).toHaveLength(1)
    expect(outcomes.filter((outcome) => outcome === 'insufficient-credit')).toHaveLength(1)
    expect(await store.listOwnedPins(wallet)).toHaveLength(1)
  })

  it('charges the first day once: a pin removed and pinned again on the same day adds no charge', async () => {
    const wallet = '0x00000000000000000000000000000000000000f3'
    const billing = createPostgresBillingStore(db)
    await billing.ensureAccount(wallet)
    await fund(wallet, DAILY * 3)
    const store = createPostgresPinStore(db, CAPS)
    const key = { chainId: 84532, contract: '0x00000000000000000000000000000000000000f3' }
    const input = { ...key, walletAddress: wallet, standard: 'erc721', name: null, now: T0, dailyMicroDollars: DAILY }
    expect(await store.insertOwnedPin(input)).toBe('created')
    expect(await billing.sumLedger({ walletAddress: wallet })).toBe(DAILY * 2)
    expect(await deleteOwnedPin({ releasePin: releaseOwned, key, walletAddress: wallet })).toBe('deleted')
    expect(await store.insertOwnedPin(input)).toBe('created')
    expect(await billing.sumLedger({ walletAddress: wallet })).toBe(DAILY * 2)
  })

  it('counts the items and bytes a pinned contract stores', async () => {
    const pins = createPostgresPinStore(db, CAPS)
    const key = { chainId: 84532, contract: '0x00000000000000000000000000000000000000d2' }
    await fund(OWNER, DAILY)
    await pins.insertOwnedPin({
      ...key,
      walletAddress: OWNER,
      standard: 'erc1155',
      name: null,
      now: T0,
      dailyMicroDollars: DAILY,
    })
    for (const [tokenNumber, byteSize] of [
      ['1', 100],
      ['2', 250],
    ] as const) {
      await db.insert(schema.itemImage).values({
        chainId: key.chainId,
        contract: key.contract,
        tokenNumber,
        sha256: `${tokenNumber}`.padStart(64, 'a'),
        byteSize,
        contentType: 'image/png',
        reason: 'pinned',
      })
    }
    const [pin] = (await pins.listOwnedPins(OWNER)).filter((candidate) => candidate.contract === key.contract)
    expect(pin).toMatchObject({ standard: 'erc1155', name: null, itemsStored: 2, bytesStored: 350 })
  })

  it("one account does not see or remove another's pin, and the release deletes nothing", async () => {
    const pins = createPostgresPinStore(db, CAPS)
    const key = { chainId: 84532, contract: '0x00000000000000000000000000000000000000d3' }
    await fund(OWNER, DAILY)
    await pins.insertOwnedPin({
      ...key,
      walletAddress: OWNER,
      standard: 'erc721',
      name: null,
      now: T0,
      dailyMicroDollars: DAILY,
    })
    expect((await pins.listOwnedPins(OTHER)).map((pin) => pin.contract)).not.toContain(key.contract)
    expect(await deleteOwnedPin({ releasePin: releaseOwned, key, walletAddress: OTHER })).toBe('not-found')
    expect(await pins.findPinOwner(key)).toBe(OWNER)
  })

  it('promotes the most recent stored hot pictures only while the slot caps hold, and leaves the rest hot', async () => {
    // Its own wallet and contract: other tests pin for OWNER, and a shared contract would already be pinned.
    const wallet = '0x00000000000000000000000000000000000000a7'
    const pins = createPostgresPinStore(db, { itemCap: 10, byteCap: 1000 })
    const key = { chainId: 84532, contract: '0x00000000000000000000000000000000000000d7' }
    for (const [tokenNumber, requestedAt] of [
      ['1', '2026-12-01T00:00:00.000Z'],
      ['2', '2026-12-02T00:00:00.000Z'],
    ] as const) {
      await db.insert(schema.itemImage).values({
        chainId: key.chainId,
        contract: key.contract,
        tokenNumber,
        sha256: `${tokenNumber}`.padStart(64, 'c'),
        byteSize: 600,
        contentType: 'image/png',
        reason: 'hot',
        lastRequestedAt: new Date(requestedAt),
      })
    }
    await createPostgresBillingStore(db).ensureAccount(wallet)
    await fund(wallet, DAILY)
    expect(
      await pins.insertOwnedPin({
        ...key,
        walletAddress: wallet,
        standard: 'erc721',
        name: null,
        now: T0,
        dailyMicroDollars: DAILY,
      }),
    ).toBe('created')
    const rows = await db
      .select({ tokenNumber: schema.itemImage.tokenNumber, reason: schema.itemImage.reason })
      .from(schema.itemImage)
      .where(and(eq(schema.itemImage.chainId, key.chainId), eq(schema.itemImage.contract, key.contract)))
    expect(Object.fromEntries(rows.map((row) => [row.tokenNumber, row.reason]))).toEqual({ '1': 'hot', '2': 'pinned' })
  })

  it('releases a pin only for its owner, and demotes its stored items in the same step', async () => {
    const key = { chainId: 84532, contract: '0x00000000000000000000000000000000000000d5' }
    const pins = createPostgresPinStore(db, CAPS)
    await fund(OWNER, DAILY)
    await pins.insertOwnedPin({
      ...key,
      walletAddress: OWNER,
      standard: 'erc721',
      name: null,
      now: T0,
      dailyMicroDollars: DAILY,
    })
    await db.insert(schema.itemImage).values({
      chainId: key.chainId,
      contract: key.contract,
      tokenNumber: '7',
      sha256: 'd'.repeat(64),
      byteSize: 10,
      contentType: 'image/png',
      reason: 'pinned',
    })
    const items = createItemStore({ database: db, store: NO_BLOBS, now: () => T0.getTime(), settings: SETTINGS })
    expect(await items.releaseOwnedPin({ ...key, ownerId: OTHER })).toBe(false)
    expect(await pins.findPinOwner(key)).toBe(OWNER)
    expect(await items.releaseOwnedPin({ ...key, ownerId: OWNER })).toBe(true)
    expect(await pins.findPinOwner(key)).toBeUndefined()
    const [row] = await db
      .select({ reason: schema.itemImage.reason })
      .from(schema.itemImage)
      .where(and(eq(schema.itemImage.chainId, key.chainId), eq(schema.itemImage.contract, key.contract)))
    expect(row.reason).toBe('hot')
  })

  it('writes one charge per pin and UTC day, with its ledger row, and reports a repeat as not written', async () => {
    const wallet = '0x00000000000000000000000000000000000000e1'
    const pins = createPostgresPinStore(db, CAPS)
    const billing = createPostgresBillingStore(db)
    await billing.ensureAccount(wallet)
    const charge = {
      walletAddress: wallet,
      chainId: 84532,
      contract: '0x00000000000000000000000000000000000000c9',
      day: '2026-12-01',
      amountChargedMicroDollars: DAILY,
    }
    expect(await pins.recordPinCharge(charge)).toBe(true)
    expect(await pins.recordPinCharge(charge)).toBe(false)
    expect(await pins.recordPinCharge({ ...charge, contract: '0x00000000000000000000000000000000000000ca' })).toBe(true)
    expect(await billing.sumLedger({ walletAddress: wallet })).toBe(-DAILY * 2)
    await pins.recordUsageSnapshot({
      walletAddress: wallet,
      day: '2026-12-01',
      contractsPinned: 2,
      itemsStored: 3,
      bytesStored: 4,
    })
    expect(await pins.listUsageDaily(wallet, '2026-12-01')).toEqual([
      { day: '2026-12-01', amountChargedMicroDollars: DAILY * 2, contractsPinned: 2, itemsStored: 3, bytesStored: 4 },
    ])
  })

  it('charges each pin once a day, and a pin charged when it was pinned is not charged again that day', async () => {
    const wallet = '0x00000000000000000000000000000000000000e4'
    const pinned = { chainId: 84532, contract: '0x00000000000000000000000000000000000000d6' }
    const pins = createPostgresPinStore(db, CAPS)
    const billing = createPostgresBillingStore(db)
    await billing.ensureAccount(wallet)
    await fund(wallet, DAILY * 10)
    await pins.insertOwnedPin({
      ...pinned,
      walletAddress: wallet,
      standard: 'erc721',
      name: null,
      now: T0,
      dailyMicroDollars: DAILY,
    })
    const run = (now: Date) =>
      runDailyCharge({
        store: { ...pins, balanceMicroDollars: (walletAddress) => billing.sumLedger({ walletAddress }) },
        releasePin: releaseOwned,
        slotMonthlyDollars: 10,
        graceDays: 7,
        now,
      })
    // The pin was charged when it was made, so the same day's run charges nothing.
    expect((await run(T0)).accountsCharged).toBe(0)
    expect(await billing.sumLedger({ walletAddress: wallet })).toBe(DAILY * 9)
    // The next UTC day, the run charges the pin once.
    // Other accounts in this database are charged by the same run, so the check is on this account's ledger.
    expect((await run(new Date(T0.getTime() + DAY_MS))).accountsCharged).toBeGreaterThan(0)
    expect(await billing.sumLedger({ walletAddress: wallet })).toBe(DAILY * 8)
    expect((await run(new Date(T0.getTime() + DAY_MS + 60_000))).accountsCharged).toBe(0)
  })

  it('starts grace when the balance runs out, and releases the pins once the period has passed', async () => {
    const wallet = '0x00000000000000000000000000000000000000e2'
    const pinned = { chainId: 84532, contract: '0x00000000000000000000000000000000000000d4' }
    const pins = createPostgresPinStore(db, CAPS)
    const billing = createPostgresBillingStore(db)
    await billing.ensureAccount(wallet)
    await pins.insertOwnedPin({
      ...pinned,
      walletAddress: wallet,
      standard: 'erc721',
      name: null,
      now: T0,
      dailyMicroDollars: 0,
    })
    const run = (now: Date) =>
      runDailyCharge({
        store: { ...pins, balanceMicroDollars: (walletAddress) => billing.sumLedger({ walletAddress }) },
        releasePin: releaseOwned,
        slotMonthlyDollars: 10,
        graceDays: 7,
        now,
      })

    expect((await run(T0)).accountsCharged).toBeGreaterThanOrEqual(0)
    expect(await pins.readGraceStartedAt(wallet)).toEqual(T0)
    // A second pass the same day charges nothing and keeps the pin.
    expect(await run(new Date(T0.getTime() + 3 * 60 * 60 * 1000))).toEqual({ accountsCharged: 0, pinsReleased: 0 })
    expect(await pins.findPinOwner(pinned)).toBe(wallet)
    // Eight days later, grace has run out: the next charge releases the pin.
    await run(new Date(T0.getTime() + 8 * DAY_MS))
    expect(await pins.findPinOwner(pinned)).toBeUndefined()
    expect(await pins.listAccountsWithPins()).not.toContain(wallet)
  })

  it('clears grace when a top-up makes the balance positive again', async () => {
    const wallet = '0x00000000000000000000000000000000000000e3'
    const pins = createPostgresPinStore(db, CAPS)
    const billing = createPostgresBillingStore(db)
    await billing.ensureAccount(wallet)
    await pins.writeGraceStartedAt(wallet, T0)
    await billing.insertLedgerRow({
      walletAddress: wallet,
      kind: 'top-up',
      amountMicroDollars: 1_000_000,
      chain: 'base',
      transactionHash: '0xe3',
    })
    expect(await pins.readGraceStartedAt(wallet)).toEqual(T0)
    await runDailyCharge({
      store: { ...pins, balanceMicroDollars: (w) => billing.sumLedger({ walletAddress: w }) },
      releasePin: releaseOwned,
      slotMonthlyDollars: 10,
      graceDays: 7,
      now: T0,
    })
    expect(await pins.readGraceStartedAt(wallet)).toBeNull()
  })
})

/** The release the pin routes use in production, with the item store's owner-scoped delete on this database. */
const releaseOwned = async (key: ContractKey & { walletAddress: string }): Promise<boolean> => {
  const items = createItemStore({ database: releaseDatabase(), store: NO_BLOBS, now: Date.now, settings: SETTINGS })
  return items.releaseOwnedPin({ chainId: key.chainId, contract: key.contract, ownerId: key.walletAddress })
}

/** The shared database handle the tests above opened. */
const releaseDatabase = (): DrizzleDB => sharedDatabase as DrizzleDB
let sharedDatabase: unknown
