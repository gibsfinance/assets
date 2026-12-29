import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDrizzleHarness, renderSql, sqlParams } from '../db/__testing__/drizzle-harness'
import { createMemoryBlobStore } from '../image-store/__testing__/memory-store'
import {
  chooseHotEvictions,
  createItemStore,
  itemStore,
  needsTouch,
  normalizeContract,
  type HotRow,
  type ItemStoreSettings,
} from './item-store'

const harness = createDrizzleHarness()
/** The harness stands in for the Drizzle handle; its chain types are looser than the real ones. */
const fakeDatabase = harness.db as never
vi.mock('../db/drizzle', () => ({ getDrizzle: () => harness.db }))
vi.mock('../image-store', () => ({ getImageStore: () => ({}) }))

const CONTRACT = '0x00000000000000000000000000000000000000aa'
const PICTURE = { mediaType: 'image/png', bytes: Buffer.from('89504e470d0a1a0a', 'hex') }
const request = (tokenNumber: bigint) => ({ chainId: 1, address: CONTRACT as `0x${string}`, tokenNumber })
const settings: ItemStoreSettings = {
  hotRequestThreshold: 2,
  hotWindowMs: 60_000,
  hotMaxItems: 10,
  hotMaxBytes: 1_000_000,
  pinnedMaxItems: 5,
  slotItemCap: 10,
  slotByteCap: 1_000_000,
  touchIntervalMs: 300_000,
}

/** A store over the harness database, a memory image store and a clock that stands still. */
const build = (overrides: Partial<ItemStoreSettings> = {}, now = () => 1_000) => {
  const store = createMemoryBlobStore()
  const item = createItemStore({
    database: fakeDatabase,
    store,
    now,
    settings: { ...settings, ...overrides },
  })
  return { item, store }
}

const row = (tokenNumber: string, byteSize: number): HotRow => ({
  chainId: 1,
  contract: CONTRACT,
  tokenNumber,
  byteSize,
})

const queriesOf = (root: string) => harness.queries.filter((query) => query.root === root)
const argsOf = (query: { steps: { method: string; args: unknown[] }[] }, method: string) =>
  query.steps.find((step) => step.method === method)?.args[0]

/** Queues what a pinned offer reads: the pin the lookup sees, the advisory lock, then the pin row under its lock. */
const lockedPin = (ownerId: string | null) => {
  harness.queueResult([{ ownerId }])
  harness.queueResult([])
  harness.queueResult([{ ownerId }])
}

beforeEach(() => {
  harness.reset()
})

describe('pure helpers', () => {
  it('lowercases a contract address so one item has one key', () => {
    expect(normalizeContract('0xABCdef')).toBe('0xabcdef')
  })

  it('evicts oldest rows until the count is within bound', () => {
    const rows = [row('1', 10), row('2', 10), row('3', 10)]
    expect(
      chooseHotEvictions(rows, { count: 3, bytes: 30 }, { maxItems: 1, maxBytes: 1_000 }).map((r) => r.tokenNumber),
    ).toEqual(['1', '2'])
  })

  it('evicts oldest rows until the bytes are within bound, even when the count is fine', () => {
    const rows = [row('1', 600), row('2', 400), row('3', 300)]
    expect(
      chooseHotEvictions(rows, { count: 3, bytes: 1_300 }, { maxItems: 10, maxBytes: 1_000 }).map((r) => r.tokenNumber),
    ).toEqual(['1'])
  })

  it('evicts nothing when both bounds hold, and stops at the rows it was given', () => {
    expect(chooseHotEvictions([row('1', 1)], { count: 1, bytes: 1 }, { maxItems: 1, maxBytes: 1 })).toEqual([])
    expect(chooseHotEvictions([], { count: 5, bytes: 5 }, { maxItems: 1, maxBytes: 1 })).toEqual([])
  })

  it('writes a stored item back only when its last request is at least one window old', () => {
    expect(needsTouch(1_000, 1_000 + 299_999, 300_000)).toBe(false)
    expect(needsTouch(1_000, 1_000 + 300_000, 300_000)).toBe(true)
  })
})

describe('hot storage', () => {
  it('does not store an item asked for no more than the threshold', async () => {
    const { item } = build()
    harness.queueResult([])
    harness.queueResult([])
    await item.offer(request(7n), PICTURE)
    await item.offer(request(7n), PICTURE)
    expect(queriesOf('insert')).toHaveLength(0)
  })

  it('stores an item on the request after the threshold, as hot', async () => {
    const { item, store } = build()
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([{ count: 1 }])
    await item.offer(request(7n), PICTURE)
    await item.offer(request(7n), PICTURE)
    await item.offer(request(7n), PICTURE)
    const insert = queriesOf('insert')
    expect(insert).toHaveLength(1)
    expect(argsOf(insert[0], 'values')).toMatchObject({
      chainId: 1,
      contract: CONTRACT,
      tokenNumber: '7',
      reason: 'hot',
    })
    expect(store.blobs.size).toBe(1)
  })

  it('evicts the least recently requested hot rows when the count is over its bound', async () => {
    const { item } = build({ hotMaxItems: 10 })
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([{ count: 12, bytes: '100' }])
    harness.queueResult([row('1', 10), row('2', 10)])
    harness.queueResult([])
    await item.offer(request(9n), PICTURE)
    await item.offer(request(9n), PICTURE)
    await item.offer(request(9n), PICTURE)
    const deletes = queriesOf('delete')
    expect(deletes).toHaveLength(1)
    // Only the two oldest rows go, and the delete is limited to hot rows: a pinned row is never a candidate.
    expect(renderSql(argsOf(deletes[0], 'where') as never)).toContain('"item_image"."reason" = $')
    expect(sqlParams(argsOf(deletes[0], 'where') as never)).toContain('hot')
  })

  it('evicts by bytes alone, when the count is within bound but the bytes are not', async () => {
    const { item } = build({ hotMaxItems: 10, hotMaxBytes: 1_000 })
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([{ count: 3, bytes: '1300' }])
    harness.queueResult([row('1', 600), row('2', 400), row('3', 300)])
    harness.queueResult([])
    await item.offer(request(9n), PICTURE)
    await item.offer(request(9n), PICTURE)
    await item.offer(request(9n), PICTURE)
    const deletes = queriesOf('delete')
    expect(deletes).toHaveLength(1)
    expect(sqlParams(argsOf(deletes[0], 'where') as never)).toEqual(expect.arrayContaining(['1']))
    expect(sqlParams(argsOf(deletes[0], 'where') as never)).not.toEqual(expect.arrayContaining(['2']))
  })

  it('does not store a picture larger than the whole hot byte bound', async () => {
    const { item, store } = build({ hotRequestThreshold: 0, hotMaxBytes: 4 })
    harness.queueResult([])
    await item.offer(request(9n), PICTURE)
    expect(store.blobs.size).toBe(0)
    expect(queriesOf('insert')).toHaveLength(0)
  })

  it('stops evicting when over bound but no hot row is left to take', async () => {
    const { item } = build({ hotMaxItems: 10 })
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([{ count: 12, bytes: '0' }])
    harness.queueResult([])
    await item.offer(request(9n), PICTURE)
    await item.offer(request(9n), PICTURE)
    await item.offer(request(9n), PICTURE)
    expect(queriesOf('delete')).toHaveLength(0)
  })

  it('evicts nothing while hot storage is within both bounds', async () => {
    const { item } = build({ hotMaxItems: 10 })
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([{ count: 10, bytes: '0' }])
    await item.offer(request(9n), PICTURE)
    await item.offer(request(9n), PICTURE)
    await item.offer(request(9n), PICTURE)
    expect(queriesOf('delete')).toHaveLength(0)
  })
})

describe('reads of a stored item', () => {
  it('writes the last request time only when the stored one is a window old', async () => {
    const { item, store } = build({ touchIntervalMs: 300_000 }, () => 400_000)
    const stat = await store.put(PICTURE.bytes)
    harness.queueResult([{ sha256: stat.sha256, contentType: 'image/png', lastRequestedAt: new Date(399_000) }])
    await item.serveStored(request(7n))
    expect(queriesOf('update')).toHaveLength(0)
    harness.queueResult([{ sha256: stat.sha256, contentType: 'image/png', lastRequestedAt: new Date(100_000) }])
    await item.serveStored(request(7n))
    expect(queriesOf('update')).toHaveLength(1)
  })
})

describe('pinned contracts', () => {
  it('stores a pinned contract picture on its first request, as pinned, and evicts nothing', async () => {
    const { item } = build()
    lockedPin(null)
    harness.queueResult([{ count: 0 }])
    harness.queueResult([])
    await item.offer(request(3n), PICTURE)
    const insert = queriesOf('insert')
    expect(insert).toHaveLength(1)
    expect(argsOf(insert[0], 'values')).toMatchObject({ reason: 'pinned', tokenNumber: '3' })
    // The write runs in one transaction that takes the advisory lock first, so the bounds are read under it.
    expect(queriesOf('transaction')).toHaveLength(1)
    expect(queriesOf('execute')).toHaveLength(1)
    expect(queriesOf('delete')).toHaveLength(0)
  })

  it('stores nothing for a pinned contract past the pinned bound, and proxies it instead', async () => {
    const { item } = build()
    lockedPin(null)
    harness.queueResult([{ count: 5 }])
    await item.offer(request(3n), PICTURE)
    expect(queriesOf('insert')).toHaveLength(0)
  })

  it('pins a contract and marks its stored hot pictures as pinned', async () => {
    const { item } = build()
    harness.queueResult([])
    harness.queueResult([])
    await item.pinContract({ chainId: 1, contract: '0xABCDEF0000000000000000000000000000000001', note: 'customer' })
    const inserts = queriesOf('insert')
    expect(argsOf(inserts[0], 'values')).toMatchObject({
      contract: '0xabcdef0000000000000000000000000000000001',
      note: 'customer',
    })
    const update = queriesOf('update')
    expect(argsOf(update[0], 'set')).toEqual({ reason: 'pinned' })
  })

  it('unpins a contract, demotes its pictures to hot, and applies the hot bound', async () => {
    const { item } = build()
    harness.queueResult([])
    harness.queueResult([{ sha256: 'a'.repeat(64) }])
    harness.queueResult([{ count: 0 }])
    expect(await item.unpinContract({ chainId: 1, contract: CONTRACT })).toBe(1)
    expect(argsOf(queriesOf('update')[0], 'set')).toEqual({ reason: 'hot' })
  })

  it('lists the pinned contracts', async () => {
    const { item } = build()
    const row = { chainId: 1, contract: CONTRACT, pinnedAt: new Date(0), ownerId: null, note: null }
    harness.queueResult([row])
    expect(await item.listPinnedContracts()).toEqual([row])
  })
})

describe('serving a stored picture', () => {
  it('returns the stored bytes with their type, and renews the request time', async () => {
    const { item, store } = build({}, () => 400_000)
    const stat = await store.put(PICTURE.bytes)
    // Last requested at time 0, a window before the clock's 400_000, so the request time is written again.
    harness.queueResult([{ contentType: 'image/png', sha256: stat.sha256, lastRequestedAt: new Date(0) }])
    harness.queueResult([])
    expect(await item.serveStored(request(4n))).toEqual({ mediaType: 'image/png', bytes: PICTURE.bytes })
    expect(queriesOf('update')).toHaveLength(1)
  })

  it('answers null when no row names the item', async () => {
    const { item } = build()
    harness.queueResult([])
    expect(await item.serveStored(request(4n))).toBeNull()
  })

  it('answers null, so the item is proxied, when the stored file is missing', async () => {
    const { item } = build()
    harness.queueResult([{ contentType: 'image/png', sha256: 'b'.repeat(64) }])
    expect(await item.serveStored(request(4n))).toBeNull()
  })

  it('answers null, so the item is proxied, when the read fails', async () => {
    const failing = createItemStore({
      database: {
        select: () => {
          throw new Error('database down')
        },
      } as never,
      store: createMemoryBlobStore(),
      now: () => 1,
      settings,
    })
    expect(await failing.serveStored(request(4n))).toBeNull()
  })

  it('does not throw when a picture cannot be written, so the response is still sent', async () => {
    // The pinned check and the count pass through the harness; the write itself throws.
    const database = new Proxy(harness.db as object, {
      get: (target, key) =>
        key === 'insert'
          ? () => {
              throw new Error('disk full')
            }
          : Reflect.get(target, key),
    })
    const failing = createItemStore({
      database: database as never,
      store: createMemoryBlobStore(),
      now: () => 1,
      settings,
    })
    harness.queueResult([{ ownerId: null }])
    harness.queueResult([{ count: 0 }])
    await expect(failing.offer(request(4n), PICTURE)).resolves.toBeUndefined()
  })
})

describe('forgetting stored items', () => {
  it('deletes the rows of the named token numbers and reports how many went', async () => {
    const { item } = build()
    harness.queueResult([{ sha256: 'c'.repeat(64) }, { sha256: 'd'.repeat(64) }])
    expect(await item.forgetStoredItems({ chainId: 1, contract: CONTRACT, tokenNumbers: [1n, 2n] })).toBe(2)
    expect(sqlParams(argsOf(queriesOf('delete')[0], 'where'))).toEqual(expect.arrayContaining(['1', '2']))
  })

  it('deletes every stored item of the contract when no token number is named', async () => {
    const { item } = build()
    harness.queueResult([])
    expect(await item.forgetStoredItems({ chainId: 1, contract: CONTRACT })).toBe(0)
    expect(queriesOf('delete')).toHaveLength(1)
  })
})

describe('itemStore', () => {
  it('builds one shared store from configuration', () => {
    expect(itemStore()).toBe(itemStore())
    expect(typeof itemStore().serveStored).toBe('function')
  })
})

describe('owned pin slot caps', () => {
  const OWNER = '0x00000000000000000000000000000000000000a1'
  const usage = (count: number, bytes: string) => {
    lockedPin(OWNER)
    harness.queueResult([{ count: 0 }])
    harness.queueResult([{ count, bytes }])
  }

  it('stores a picture for an owned pin that fits both caps', async () => {
    const { item } = build()
    usage(1, '10')
    harness.queueResult([])
    await item.offer(request(3n), PICTURE)
    expect(queriesOf('insert')).toHaveLength(1)
  })

  it('refuses a picture for an owned pin already at its item cap', async () => {
    const { item } = build({ slotItemCap: 2 })
    usage(2, '10')
    await item.offer(request(3n), PICTURE)
    expect(queriesOf('insert')).toHaveLength(0)
  })

  it('refuses a picture for an owned pin whose bytes would pass its byte cap', async () => {
    const { item } = build({ slotByteCap: 20 })
    usage(1, '15')
    await item.offer(request(3n), PICTURE)
    expect(queriesOf('insert')).toHaveLength(0)
  })

  it('leaves an admin pin unaffected by the slot caps', async () => {
    const { item } = build({ slotItemCap: 0, slotByteCap: 0 })
    lockedPin(null)
    harness.queueResult([{ count: 0 }])
    harness.queueResult([])
    await item.offer(request(3n), PICTURE)
    expect(queriesOf('insert')).toHaveLength(1)
  })
})

describe('a pin that changes between the lookup and the write', () => {
  const OWNER = '0x00000000000000000000000000000000000000a1'
  const OTHER = '0x00000000000000000000000000000000000000b2'

  it('checks the slot under the pin lock, so a cap reached after the lookup refuses the picture', async () => {
    const { item } = build({ slotItemCap: 2 })
    lockedPin(OWNER)
    harness.queueResult([{ count: 0 }])
    harness.queueResult([{ count: 2, bytes: '10' }])
    await item.offer(request(3n), PICTURE)
    expect(harness.queries.map((query) => query.root)).toEqual([
      'select',
      'transaction',
      'execute',
      'select',
      'select',
      'select',
    ])
    expect(queriesOf('insert')).toHaveLength(0)
  })

  it('writes the picture as hot when the pin vanished after the lookup', async () => {
    const { item } = build({ hotRequestThreshold: 0 })
    harness.queueResult([{ ownerId: OWNER }])
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([{ count: 0, bytes: '0' }])
    await item.offer(request(3n), PICTURE)
    const inserts = queriesOf('insert')
    expect(inserts).toHaveLength(1)
    expect(argsOf(inserts[0], 'values')).toMatchObject({ reason: 'hot', tokenNumber: '3' })
  })

  it('writes the picture as hot when the pin now names another owner', async () => {
    const { item } = build({ hotRequestThreshold: 0 })
    harness.queueResult([{ ownerId: OWNER }])
    harness.queueResult([])
    harness.queueResult([{ ownerId: OTHER }])
    harness.queueResult([])
    harness.queueResult([{ count: 0, bytes: '0' }])
    await item.offer(request(3n), PICTURE)
    expect(argsOf(queriesOf('insert')[0], 'values')).toMatchObject({ reason: 'hot' })
  })

  it('writes nothing as pinned when the pin vanished and the request is at or below the hot threshold', async () => {
    const { item } = build()
    harness.queueResult([{ ownerId: OWNER }])
    harness.queueResult([])
    harness.queueResult([])
    await item.offer(request(3n), PICTURE)
    expect(queriesOf('insert')).toHaveLength(0)
  })
})

describe('releasing an owned pin', () => {
  const OWNER = '0x00000000000000000000000000000000000000a1'
  const OTHER = '0x00000000000000000000000000000000000000b2'

  it('deletes the pin for its owner, demotes its pictures to hot, and reports released', async () => {
    const { item } = build()
    harness.queueResult([{ contract: CONTRACT }])
    harness.queueResult([])
    harness.queueResult([{ count: 0, bytes: '0' }])
    expect(await item.releaseOwnedPin({ chainId: 1, contract: CONTRACT, ownerId: OWNER })).toBe(true)
    const deletes = queriesOf('delete')
    expect(sqlParams(argsOf(deletes[0], 'where') as never)).toEqual(expect.arrayContaining([CONTRACT, OWNER]))
    expect(argsOf(queriesOf('update')[0], 'set')).toEqual({ reason: 'hot' })
  })

  it('deletes nothing and demotes nothing for another owner, and reports not released', async () => {
    const { item } = build()
    harness.queueResult([])
    expect(await item.releaseOwnedPin({ chainId: 1, contract: CONTRACT, ownerId: OTHER })).toBe(false)
    const deletes = queriesOf('delete')
    expect(sqlParams(argsOf(deletes[0], 'where') as never)).toContain(OTHER)
    expect(queriesOf('update')).toHaveLength(0)
  })
})
