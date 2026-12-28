import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DrizzleDB } from '../db/drizzle'
import * as schema from '../db/schema'
import { createSession, findSessionWallet } from './sign-in'
import { createPostgresBillingStore } from './postgres-store'

/**
 * The billing store against a real Postgres database. Skipped unless `BILLING_TEST_DATABASE_URL` names an
 * empty database, so the ordinary test run needs no Docker. Run it with a throwaway container:
 *
 *   docker run -d --rm --name gib-billing-test -e POSTGRES_PASSWORD=test -p 54329:5432 postgres:16
 *   BILLING_TEST_DATABASE_URL=postgres://postgres:test@localhost:54329/postgres \
 *     yarn workspace server run vitest run src/billing/postgres-store.database.test.ts
 *
 * The test applies every Drizzle migration first, so the unique index it relies on is the one production has.
 */

const databaseUrl = process.env.BILLING_TEST_DATABASE_URL
const here = path.dirname(fileURLToPath(import.meta.url))
const migrationsFolder = path.join(here, '..', '..', 'drizzle')

const FIRST_WALLET = '0x00000000000000000000000000000000000000a1'
const SECOND_WALLET = '0x00000000000000000000000000000000000000b2'
const PAYMENT_HASH = `0x${'de'.repeat(32)}`

describe.skipIf(!databaseUrl)('billing store on Postgres', () => {
  let db: DrizzleDB
  let closeClient: () => Promise<void>

  beforeAll(async () => {
    const handle = drizzle({ connection: { connectionString: databaseUrl as string }, schema, casing: 'snake_case' })
    db = handle as unknown as DrizzleDB
    closeClient = () => (handle.$client as unknown as { end(): Promise<void> }).end()
    await migrate(handle, { migrationsFolder })
  })

  afterAll(async () => {
    await closeClient?.()
  })

  it('consumes a sign-in nonce once, and never an expired one', async () => {
    const store = createPostgresBillingStore(db)
    const now = new Date()
    await store.saveNonce({ nonce: 'once-nonce', expiresAt: new Date(now.getTime() + 60_000) })
    expect(await store.consumeNonce({ nonce: 'once-nonce', now })).toBe(true)
    expect(await store.consumeNonce({ nonce: 'once-nonce', now })).toBe(false)
    await store.saveNonce({ nonce: 'expired-nonce', expiresAt: new Date(now.getTime() - 1) })
    expect(await store.consumeNonce({ nonce: 'expired-nonce', now })).toBe(false)
  })

  it('keeps one account ledger away from another signed-in session', async () => {
    const store = createPostgresBillingStore(db)
    const now = new Date()
    await store.ensureAccount(FIRST_WALLET)
    await store.ensureAccount(SECOND_WALLET)
    await store.insertLedgerRow({
      walletAddress: FIRST_WALLET,
      kind: 'top-up',
      amountMicroDollars: 5_000_000,
      chain: 'eip155:84532',
      transactionHash: `0x${'a1'.repeat(32)}`,
    })
    const secondSession = await createSession({ store, walletAddress: SECOND_WALLET, now })
    const signedInWallet = await findSessionWallet({ store, token: secondSession.token, now })
    expect(signedInWallet).toBe(SECOND_WALLET)
    const rows = await store.listLedgerRows({ walletAddress: signedInWallet as string })
    expect(rows).toEqual([])
    expect(await store.sumLedger({ walletAddress: signedInWallet as string })).toBe(0)
    expect(await store.sumLedger({ walletAddress: FIRST_WALLET })).toBe(5_000_000)
  })

  it('credits one chain and transaction hash once, and a different chain separately', async () => {
    const store = createPostgresBillingStore(db)
    const payment = {
      walletAddress: SECOND_WALLET,
      kind: 'top-up',
      amountMicroDollars: 2_000_000,
      chain: 'eip155:84532',
      transactionHash: PAYMENT_HASH,
    }
    expect(await store.insertLedgerRow(payment)).toBe(true)
    expect(await store.insertLedgerRow(payment)).toBe(false)
    expect(await store.insertLedgerRow({ ...payment, amountMicroDollars: 9_000_000 })).toBe(false)
    expect(await store.insertLedgerRow({ ...payment, chain: 'eip155:8453' })).toBe(true)
    expect(await store.sumLedger({ walletAddress: SECOND_WALLET })).toBe(4_000_000)
  })
})
