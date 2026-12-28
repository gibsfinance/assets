import { describe, expect, it, vi } from 'vitest'
import type { DrizzleDB } from '../db/drizzle'
import { createPostgresPinStore } from './pin-store'

vi.mock('../db/drizzle', () => ({ getDrizzle: () => ({ marker: 'drizzle' }) }))
const { unpinContract } = vi.hoisted(() => ({ unpinContract: vi.fn(async () => 0) }))
vi.mock('../item-image/item-store', () => ({ itemStore: () => ({ unpinContract }) }))

describe('getProductionPinStore', () => {
  it('builds the pin store on the shared database handle', async () => {
    const { getProductionPinStore } = await import('./pin-store')
    const store = await getProductionPinStore()
    expect(typeof store.listOwnedPins).toBe('function')
    expect(typeof store.listUsageDaily).toBe('function')
  })
})

describe('releaseProductionPin', () => {
  it('unpins the contract through the item store', async () => {
    const { releaseProductionPin } = await import('./pin-store')
    await releaseProductionPin({ chainId: 1, contract: '0x00000000000000000000000000000000000000c3' })
    expect(unpinContract).toHaveBeenCalledWith({ chainId: 1, contract: '0x00000000000000000000000000000000000000c3' })
  })
})

/**
 * A stand-in database: every query resolves to `result`, and a transaction runs its callback on the same stand-in.
 * The SQL is checked by `pin-store.database.test.ts` against a real Postgres.
 */
const scriptedDb = (result: unknown[]): DrizzleDB => {
  const query: ProxyHandler<object> = {
    get: (_target, property) => {
      if (property === 'then')
        return (resolve: (value: unknown) => void, reject: (error: unknown) => void) =>
          Promise.resolve(result).then(resolve, reject)
      return () => new Proxy({}, query)
    },
  }
  const database: ProxyHandler<object> = {
    get: (_target, property) =>
      property === 'transaction'
        ? (run: (transaction: DrizzleDB) => Promise<unknown>) => run(scriptedDb(result))
        : () => new Proxy({}, query),
  }
  return new Proxy({}, database) as unknown as DrizzleDB
}

const KEY = { chainId: 1, contract: '0x00000000000000000000000000000000000000c3' }
const WALLET = '0x00000000000000000000000000000000000000a1'
const NOW = new Date('2026-12-27T12:00:00.000Z')

describe('pin store queries', () => {
  it('reads the owner of a pin, or undefined when it is not pinned', async () => {
    expect(await createPostgresPinStore(scriptedDb([{ ownerId: WALLET }])).findPinOwner(KEY)).toBe(WALLET)
    expect(await createPostgresPinStore(scriptedDb([])).findPinOwner(KEY)).toBeUndefined()
  })

  it('lists owned pins with their storage counts', async () => {
    const row = { chainId: 1, contract: KEY.contract, standard: 'erc721', pinnedAt: NOW, ownerId: WALLET }
    const pins = await createPostgresPinStore(scriptedDb([row])).listOwnedPins(WALLET)
    expect(pins).toEqual([
      { chainId: 1, contract: KEY.contract, standard: 'erc721', pinnedAt: NOW, itemsStored: 0, bytesStored: 0 },
    ])
  })

  it('pins once: a conflict writes nothing, a new pin also marks its stored items pinned', async () => {
    expect(
      await createPostgresPinStore(scriptedDb([])).insertOwnedPin({
        ...KEY,
        walletAddress: WALLET,
        standard: 'erc721',
        now: NOW,
      }),
    ).toBe(false)
    expect(
      await createPostgresPinStore(scriptedDb([{ contract: KEY.contract }])).insertOwnedPin({
        ...KEY,
        walletAddress: WALLET,
        standard: 'erc721',
        now: NOW,
      }),
    ).toBe(true)
  })

  it('lists the accounts that own pins, and those in grace, skipping owner-less pins', async () => {
    expect(
      await createPostgresPinStore(scriptedDb([{ ownerId: WALLET }, { ownerId: null }])).listAccountsWithPins(),
    ).toEqual([WALLET])
    expect(await createPostgresPinStore(scriptedDb([{ walletAddress: WALLET }])).listAccountsInGrace()).toEqual([
      WALLET,
    ])
  })

  it('writes one charge per account and day, and reports a repeat as not written', async () => {
    const row = {
      walletAddress: WALLET,
      day: '2026-12-27',
      contractsPinned: 1,
      itemsStored: 0,
      bytesStored: 0,
      amountChargedMicroDollars: 1,
      now: NOW,
    }
    expect(await createPostgresPinStore(scriptedDb([{ day: '2026-12-27' }])).recordDailyCharge(row)).toBe(true)
    expect(await createPostgresPinStore(scriptedDb([])).recordDailyCharge(row)).toBe(false)
  })

  it('reads and writes the grace start, null when none is recorded', async () => {
    expect(await createPostgresPinStore(scriptedDb([])).readGraceStartedAt(WALLET)).toBeNull()
    expect(await createPostgresPinStore(scriptedDb([{ graceStartedAt: NOW }])).readGraceStartedAt(WALLET)).toEqual(NOW)
    await expect(createPostgresPinStore(scriptedDb([])).writeGraceStartedAt(WALLET, null)).resolves.toBeUndefined()
  })

  it('lists one account usage from a day onward', async () => {
    const usage = {
      day: '2026-12-27',
      amountChargedMicroDollars: 1,
      contractsPinned: 1,
      itemsStored: 0,
      bytesStored: 0,
    }
    expect(await createPostgresPinStore(scriptedDb([usage])).listUsageDaily(WALLET, '2026-12-27')).toEqual([usage])
  })
})
