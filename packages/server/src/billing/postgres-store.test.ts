import { describe, expect, it } from 'vitest'
import type { DrizzleDB } from '../db/drizzle'
import { createPostgresBillingStore, getProductionBillingStore } from './postgres-store'

/**
 * A stand-in for the Drizzle handle. Every call returns a chain that resolves to `result`, so each store
 * method runs its real query-building code and gets a scripted answer. The SQL itself is checked by the
 * Postgres integration test, which runs the unique index against a real database.
 */
const scriptedDatabase = (result: unknown[]): DrizzleDB => {
  const chain: ProxyHandler<object> = {
    get: (_target, property) => {
      if (property === 'then')
        return (resolve: (value: unknown) => void, reject: (error: unknown) => void) =>
          Promise.resolve(result).then(resolve, reject)
      return () => new Proxy({}, chain)
    },
  }
  return new Proxy({}, chain) as unknown as DrizzleDB
}

describe('createPostgresBillingStore', () => {
  it('reports a nonce as consumed only when a row was deleted', async () => {
    const now = new Date()
    expect(await createPostgresBillingStore(scriptedDatabase([{ nonce: 'n' }])).consumeNonce({ nonce: 'n', now })).toBe(
      true,
    )
    expect(await createPostgresBillingStore(scriptedDatabase([])).consumeNonce({ nonce: 'n', now })).toBe(false)
  })

  it('finds the wallet of a session, or null when there is none', async () => {
    const now = new Date()
    const found = createPostgresBillingStore(scriptedDatabase([{ walletAddress: '0xabc' }]))
    expect(await found.findSessionWallet({ tokenHash: 'h', now })).toBe('0xabc')
    const missing = createPostgresBillingStore(scriptedDatabase([]))
    expect(await missing.findSessionWallet({ tokenHash: 'h', now })).toBeNull()
  })

  it('reports a ledger row as inserted only when the unique pair was free', async () => {
    const row = {
      walletAddress: '0xabc',
      kind: 'top-up',
      amountMicroDollars: 5_000_000,
      chain: 'eip155:84532',
      transactionHash: '0xdead',
    }
    expect(await createPostgresBillingStore(scriptedDatabase([{ id: 7 }])).insertLedgerRow(row)).toBe(true)
    expect(await createPostgresBillingStore(scriptedDatabase([])).insertLedgerRow(row)).toBe(false)
  })

  it('lists ledger rows as stored', async () => {
    const createdAt = new Date('2026-12-27T00:00:00.000Z')
    const rows = [{ id: 2, kind: 'top-up', amountMicroDollars: 1, chain: null, transactionHash: null, createdAt }]
    expect(await createPostgresBillingStore(scriptedDatabase(rows)).listLedgerRows({ walletAddress: '0xabc' })).toEqual(
      rows,
    )
  })

  it('reads the ledger sum from its text form, and zero when there are no rows', async () => {
    expect(
      await createPostgresBillingStore(scriptedDatabase([{ total: '12000000' }])).sumLedger({ walletAddress: '0xabc' }),
    ).toBe(12_000_000)
    expect(await createPostgresBillingStore(scriptedDatabase([])).sumLedger({ walletAddress: '0xabc' })).toBe(0)
  })

  it('builds the production store on the shared database handle without querying it', async () => {
    const store = await getProductionBillingStore()
    expect(typeof store.sumLedger).toBe('function')
  })

  it('runs the write methods without reading a result', async () => {
    const store = createPostgresBillingStore(scriptedDatabase([]))
    const expiresAt = new Date()
    await store.saveNonce({ nonce: 'n', expiresAt })
    await store.ensureAccount('0xabc')
    await store.insertSession({ tokenHash: 'h', walletAddress: '0xabc', expiresAt })
    await store.deleteSession({ tokenHash: 'h' })
    expect(true).toBe(true)
  })
})
