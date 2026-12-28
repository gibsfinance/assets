import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { and, eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DrizzleDB } from '../db/drizzle'
import * as schema from '../db/schema'
import { runDailyCharge } from './daily-charge'
import { createPostgresPinStore } from './pin-store'
import { createPostgresBillingStore } from './postgres-store'
import { deleteOwnedPin, type ContractKey } from './pins'

/**
 * Pins and the daily charge against a real Postgres database. Skipped unless `BILLING_TEST_DATABASE_URL` names an
 * empty database, so the ordinary test run needs no Docker. Run it with a throwaway container:
 *
 *   docker run -d --rm --name gib-billing-test -e POSTGRES_PASSWORD=test -p 54331:5432 postgres:16
 *   BILLING_TEST_DATABASE_URL=postgres://postgres:test@localhost:54331/postgres \
 *     yarn workspace server run vitest run src/billing/pin-store.database.test.ts
 */

const databaseUrl = process.env.BILLING_TEST_DATABASE_URL
const here = path.dirname(fileURLToPath(import.meta.url))
const migrationsFolder = path.join(here, '..', '..', 'drizzle')
const DAY_MS = 24 * 60 * 60 * 1000
const OWNER = '0x00000000000000000000000000000000000000a1'
const OTHER = '0x00000000000000000000000000000000000000b2'
const T0 = new Date('2026-12-01T06:00:00.000Z')

describe.skipIf(!databaseUrl)('pins and the daily charge on Postgres', () => {
  let db: DrizzleDB
  let close: () => Promise<void>

  beforeAll(async () => {
    const handle = drizzle({ connection: { connectionString: databaseUrl as string }, schema, casing: 'snake_case' })
    await migrate(handle, { migrationsFolder })
    db = handle as unknown as DrizzleDB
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
    const store = createPostgresPinStore(db)
    const key = { chainId: 84532, contract: '0x00000000000000000000000000000000000000d1' }
    expect(await store.insertOwnedPin({ ...key, walletAddress: OWNER, standard: 'erc721', now: T0 })).toBe(true)
    expect(await store.insertOwnedPin({ ...key, walletAddress: OTHER, standard: 'erc721', now: T0 })).toBe(false)
    expect(await store.findPinOwner(key)).toBe(OWNER)
    expect(
      await store.findPinOwner({ chainId: 84532, contract: '0x0000000000000000000000000000000000000f00' }),
    ).toBeUndefined()
  })

  it('counts the items and bytes a pinned contract stores', async () => {
    const pins = createPostgresPinStore(db)
    const key = { chainId: 84532, contract: '0x00000000000000000000000000000000000000d2' }
    await pins.insertOwnedPin({ ...key, walletAddress: OWNER, standard: 'erc1155', now: T0 })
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
    expect(pin).toMatchObject({ standard: 'erc1155', itemsStored: 2, bytesStored: 350 })
  })

  it("one account does not see or remove another's pin", async () => {
    const pins = createPostgresPinStore(db)
    const key = { chainId: 84532, contract: '0x00000000000000000000000000000000000000d3' }
    await pins.insertOwnedPin({ ...key, walletAddress: OWNER, standard: 'erc721', now: T0 })
    expect((await pins.listOwnedPins(OTHER)).map((pin) => pin.contract)).not.toContain(key.contract)
    expect(await deleteOwnedPin({ store: pins, releasePin: async () => {}, key, walletAddress: OTHER })).toBe(
      'not-found',
    )
    expect(await pins.findPinOwner(key)).toBe(OWNER)
  })

  it('writes one charge per account and UTC day, with its ledger row', async () => {
    const wallet = '0x00000000000000000000000000000000000000e1'
    const pins = createPostgresPinStore(db)
    const billing = createPostgresBillingStore(db)
    await billing.ensureAccount(wallet)
    const row = {
      walletAddress: wallet,
      day: '2026-12-01',
      contractsPinned: 1,
      itemsStored: 0,
      bytesStored: 0,
      amountChargedMicroDollars: 322_581,
      now: T0,
    }
    expect(await pins.recordDailyCharge(row)).toBe(true)
    expect(await pins.recordDailyCharge(row)).toBe(false)
    expect(await billing.sumLedger({ walletAddress: wallet })).toBe(-322_581)
    expect(await pins.listUsageDaily(wallet, '2026-12-01')).toEqual([
      { day: '2026-12-01', amountChargedMicroDollars: 322_581, contractsPinned: 1, itemsStored: 0, bytesStored: 0 },
    ])
  })

  it('starts grace when the balance runs out, and releases the pins once the period has passed', async () => {
    const wallet = '0x00000000000000000000000000000000000000e2'
    const pinned = { chainId: 84532, contract: '0x00000000000000000000000000000000000000d4' }
    const pins = createPostgresPinStore(db)
    const billing = createPostgresBillingStore(db)
    await billing.ensureAccount(wallet)
    await pins.insertOwnedPin({ ...pinned, walletAddress: wallet, standard: 'erc721', now: T0 })
    const run = (now: Date) =>
      runDailyCharge({
        store: {
          ...pins,
          balanceMicroDollars: (walletAddress) => billing.sumLedger({ walletAddress }),
        },
        releasePin: async (key) => {
          await db.delete(schema.itemPinnedContract).where(eqPin(key))
        },
        slotMonthlyDollars: 10,
        graceDays: 7,
        now,
      })

    expect((await run(T0)).accountsCharged).toBeGreaterThanOrEqual(1)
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
    const pins = createPostgresPinStore(db)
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
      releasePin: async () => {},
      slotMonthlyDollars: 10,
      graceDays: 7,
      now: T0,
    })
    expect(await pins.readGraceStartedAt(wallet)).toBeNull()
  })
})

/** The condition that matches one pin by its key. */
const eqPin = (key: ContractKey) =>
  and(eq(schema.itemPinnedContract.chainId, key.chainId), eq(schema.itemPinnedContract.contract, key.contract))
