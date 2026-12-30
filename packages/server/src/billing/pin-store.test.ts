import { describe, expect, it, vi } from 'vitest'
import type { DrizzleDB } from '../db/drizzle'
import { createPostgresPinStore } from './pin-store'

vi.mock('../db/drizzle', () => ({ getDrizzle: () => ({ marker: 'drizzle' }) }))
const { releaseOwnedPin } = vi.hoisted(() => ({ releaseOwnedPin: vi.fn(async () => true) }))
vi.mock('../item-image/item-store', () => ({ itemStore: () => ({ releaseOwnedPin }) }))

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
    const contract = '0x00000000000000000000000000000000000000c3'
    expect(await releaseProductionPin({ chainId: 1, contract, walletAddress: WALLET })).toBe(true)
    expect(releaseOwnedPin).toHaveBeenCalledWith({ chainId: 1, contract, ownerId: WALLET })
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

/** The store on the stand-in database, with the slot caps the production store reads from settings. */
const pinStoreOn = (db: DrizzleDB) => createPostgresPinStore(db, { itemCap: 10, byteCap: 1000 })

/**
 * A stand-in database that answers the queries in order: each awaited query takes the next result, and a transaction
 * shares the same queue. A query past the end answers no rows.
 */
const queuedDb = (results: unknown[][]): DrizzleDB => {
  const pending = [...results]
  const query: ProxyHandler<object> = {
    get: (_target, property) => {
      if (property === 'then')
        return (resolve: (value: unknown) => void, reject: (error: unknown) => void) =>
          Promise.resolve(pending.shift() ?? []).then(resolve, reject)
      return () => new Proxy({}, query)
    },
  }
  const database: ProxyHandler<object> = {
    get: (_target, property) =>
      property === 'transaction'
        ? (run: (transaction: DrizzleDB) => Promise<unknown>) => run(queued)
        : () => new Proxy({}, query),
  }
  const queued = new Proxy({}, database) as unknown as DrizzleDB
  return queued
}

describe('pin store queries', () => {
  it('reads the owner of a pin, or undefined when it is not pinned', async () => {
    expect(await pinStoreOn(scriptedDb([{ ownerId: WALLET }])).findPinOwner(KEY)).toBe(WALLET)
    expect(await pinStoreOn(scriptedDb([])).findPinOwner(KEY)).toBeUndefined()
  })

  it('lists owned pins with their storage counts', async () => {
    const row = { chainId: 1, contract: KEY.contract, standard: 'erc721', name: null, pinnedAt: NOW, ownerId: WALLET }
    const pins = await pinStoreOn(scriptedDb([row])).listOwnedPins(WALLET)
    expect(pins).toEqual([
      {
        chainId: 1,
        contract: KEY.contract,
        standard: 'erc721',
        name: null,
        pinnedAt: NOW,
        itemsStored: 0,
        bytesStored: 0,
      },
    ])
  })

  it('lists the accounts that own pins, and those in grace, skipping owner-less pins', async () => {
    expect(await pinStoreOn(scriptedDb([{ ownerId: WALLET }, { ownerId: null }])).listAccountsWithPins()).toEqual([
      WALLET,
    ])
    expect(await pinStoreOn(scriptedDb([{ walletAddress: WALLET }])).listAccountsInGrace()).toEqual([WALLET])
  })

  it('reads and writes the grace start, null when none is recorded', async () => {
    expect(await pinStoreOn(scriptedDb([])).readGraceStartedAt(WALLET)).toBeNull()
    expect(await pinStoreOn(scriptedDb([{ graceStartedAt: NOW }])).readGraceStartedAt(WALLET)).toEqual(NOW)
    await expect(pinStoreOn(scriptedDb([])).writeGraceStartedAt(WALLET, null)).resolves.toBeUndefined()
  })

  it('lists one account usage from a day onward', async () => {
    const usage = {
      day: '2026-12-27',
      amountChargedMicroDollars: 1,
      contractsPinned: 1,
      itemsStored: 0,
      bytesStored: 0,
    }
    expect(await pinStoreOn(scriptedDb([usage])).listUsageDaily(WALLET, '2026-12-27')).toEqual([usage])
  })
})

describe('pin store writes', () => {
  const DAILY = 300_000
  const CAPS = { itemCap: 10, byteCap: 1000 }
  const PIN_INPUT = {
    ...KEY,
    walletAddress: WALLET,
    standard: 'erc721',
    name: null,
    now: NOW,
    dailyMicroDollars: DAILY,
  }

  it('refuses a pin when the balance does not cover one more day for every pin owned', async () => {
    const db = queuedDb([[], [], [{ count: 2 }], [{ total: String(DAILY * 3 - 1) }]])
    expect(await createPostgresPinStore(db, CAPS).insertOwnedPin(PIN_INPUT)).toBe('insufficient-credit')
  })

  it('refuses a pin that another request wrote first, and charges nothing', async () => {
    const db = queuedDb([[], [], [{ count: 0 }], [{ total: String(DAILY) }], []])
    expect(await createPostgresPinStore(db, CAPS).insertOwnedPin(PIN_INPUT)).toBe('already-pinned')
    const seen = queuedDb([[], [{ contract: KEY.contract }]])
    expect(await createPostgresPinStore(seen, CAPS).insertOwnedPin(PIN_INPUT)).toBe('already-pinned')
  })

  it('pins, promotes the hot pictures that fit the slot, and charges the first day', async () => {
    const db = queuedDb([
      [],
      [],
      [{ count: 0 }],
      [{ total: String(DAILY) }],
      [{ contract: KEY.contract }],
      [
        { tokenNumber: '1', byteSize: 600 },
        { tokenNumber: '2', byteSize: 600 },
      ],
      [],
      [{ day: '2026-12-27' }],
      [],
      [],
    ])
    expect(await createPostgresPinStore(db, CAPS).insertOwnedPin(PIN_INPUT)).toBe('created')
  })

  it('pins without a charge when the day was already charged for this contract', async () => {
    const db = queuedDb([[], [], [{ count: 0 }], [{ total: String(DAILY) }], [{ contract: KEY.contract }], [], []])
    expect(await createPostgresPinStore(db, CAPS).insertOwnedPin(PIN_INPUT)).toBe('created')
  })

  it('writes one pin charge per contract and day, and reports a repeat as not written', async () => {
    const charge = { ...KEY, walletAddress: WALLET, day: '2026-12-27', amountChargedMicroDollars: DAILY }
    expect(
      await createPostgresPinStore(queuedDb([[{ day: '2026-12-27' }], [], []]), CAPS).recordPinCharge(charge),
    ).toBe(true)
    expect(await createPostgresPinStore(queuedDb([[]]), CAPS).recordPinCharge(charge)).toBe(false)
  })

  it('writes an account usage snapshot for a day', async () => {
    const row = { walletAddress: WALLET, day: '2026-12-27', contractsPinned: 1, itemsStored: 2, bytesStored: 3 }
    await expect(createPostgresPinStore(queuedDb([[]]), CAPS).recordUsageSnapshot(row)).resolves.toBeUndefined()
  })
})
