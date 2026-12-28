import { describe, expect, it } from 'vitest'
import type { DrizzleDB } from '../db/drizzle'
import { createPostgresBillingStore } from './postgres-store'

/**
 * The paid-authorisation methods of the Postgres store, against a stand-in handle that returns a scripted
 * answer from every call. The SQL and the unique keys are checked by the Postgres integration test.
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

/** A handle whose transaction runs its callback on the scripted handle, as the real one does. */
const transactionalDatabase = (result: unknown[]): DrizzleDB =>
  ({
    transaction: (callback: (tx: DrizzleDB) => Promise<unknown>) => callback(scriptedDatabase(result)),
  }) as unknown as DrizzleDB

const KEY = { chain: 'eip155:84532', asset: '0xusdc', payer: '0xpayer', nonce: '0xnonce' }
const STORED = {
  ...KEY,
  walletAddress: '0xwallet',
  amountMicroDollars: 5_000_000,
  status: 'settled',
  transactionHash: '0xhash',
  createdAt: new Date(0),
  updatedAt: new Date(0),
  id: 7,
}

describe('createPostgresBillingStore: paid authorisations', () => {
  it('finds a stored authorisation as a typed record, or null', async () => {
    expect(await createPostgresBillingStore(scriptedDatabase([STORED])).findPendingCredit(KEY)).toMatchObject({
      status: 'settled',
      transactionHash: '0xhash',
    })
    expect(await createPostgresBillingStore(scriptedDatabase([])).findPendingCredit(KEY)).toBeNull()
  })

  it('lists open authorisations as typed records', async () => {
    const open = await createPostgresBillingStore(scriptedDatabase([STORED])).listOpenPendingCredits()
    expect(open).toEqual([expect.objectContaining({ payer: '0xpayer', status: 'settled' })])
  })

  it('runs the record, settled and expired writes without a result to read', async () => {
    const store = createPostgresBillingStore(scriptedDatabase([]))
    await store.recordPendingCredit({ ...KEY, walletAddress: '0xwallet', amountMicroDollars: 1 })
    await store.markPendingSettled({ key: KEY, transactionHash: '0xhash' })
    await store.markPendingExpired(KEY)
  })

  it('credits nothing when no settled authorisation matches', async () => {
    const store = createPostgresBillingStore(transactionalDatabase([]))
    expect(await store.creditSettledPayment({ key: KEY, now: new Date() })).toBe(false)
  })

  it('credits nothing when the matched authorisation has no transaction hash', async () => {
    const store = createPostgresBillingStore(transactionalDatabase([{ ...STORED, transactionHash: null }]))
    expect(await store.creditSettledPayment({ key: KEY, now: new Date() })).toBe(false)
  })

  it('reports a credit as written only when the ledger row was new', async () => {
    const store = createPostgresBillingStore(transactionalDatabase([STORED]))
    expect(await store.creditSettledPayment({ key: KEY, now: new Date() })).toBe(true)
  })
})
