import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDrizzleHarness, renderSql, sqlParams } from '../db/__testing__/drizzle-harness'
import { createMemoryBlobStore } from '../image-store/__testing__/memory-store'
import { createItemStore, hotExcess, itemStore, normalizeContract, type ItemStoreSettings } from './item-store'

const harness = createDrizzleHarness()
/** The harness stands in for the Drizzle handle; its chain types are looser than the real ones. */
const fakeDatabase = harness.db as never
vi.mock('../db/drizzle', () => ({ getDrizzle: () => harness.db }))
vi.mock('../image-store', () => ({ getImageStore: () => ({}) }))

const CONTRACT = '0x00000000000000000000000000000000000000aa'
const PICTURE = { mediaType: 'image/png', bytes: Buffer.from('89504e470d0a1a0a', 'hex') }
const request = (tokenNumber: bigint) => ({ chainId: 1, address: CONTRACT as `0x${string}`, tokenNumber })
const settings: ItemStoreSettings = { hotRequestThreshold: 2, hotWindowMs: 60_000, hotMaxItems: 10, pinnedMaxItems: 5 }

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

const queriesOf = (root: string) => harness.queries.filter((query) => query.root === root)
const argsOf = (query: { steps: { method: string; args: unknown[] }[] }, method: string) =>
  query.steps.find((step) => step.method === method)?.args[0]

beforeEach(() => {
  harness.reset()
})

describe('pure helpers', () => {
  it('lowercases a contract address so one item has one key', () => {
    expect(normalizeContract('0xABCdef')).toBe('0xabcdef')
  })

  it('reports how many hot items must go, and never a negative number', () => {
    expect(hotExcess(12, 10)).toBe(2)
    expect(hotExcess(10, 10)).toBe(0)
    expect(hotExcess(3, 10)).toBe(0)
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

  it('evicts only hot rows, least recently requested first, when hot storage is over its bound', async () => {
    const { item } = build()
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([{ count: 12 }])
    harness.queueResult({ rows: [] })
    await item.offer(request(9n), PICTURE)
    await item.offer(request(9n), PICTURE)
    await item.offer(request(9n), PICTURE)
    const eviction = queriesOf('execute')
    expect(eviction).toHaveLength(1)
    const sql = eviction[0].steps[0].args[0]
    // Both the deleted rows and the rows chosen for deletion are hot rows only: a pinned row is never a candidate.
    expect(renderSql(sql).match(/"item_image"\."reason" = 'hot'/g)).toHaveLength(2)
    expect(renderSql(sql)).not.toContain('pinned')
    expect(renderSql(sql)).toContain('ORDER BY "item_image"."last_requested_at" ASC LIMIT $')
    expect(sqlParams(sql)).toEqual([2])
  })

  it('evicts nothing while hot storage is within its bound', async () => {
    const { item } = build()
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([])
    harness.queueResult([{ count: 10 }])
    await item.offer(request(9n), PICTURE)
    await item.offer(request(9n), PICTURE)
    await item.offer(request(9n), PICTURE)
    expect(queriesOf('execute')).toHaveLength(0)
  })
})

describe('pinned contracts', () => {
  it('stores a pinned contract picture on its first request, as pinned, and evicts nothing', async () => {
    const { item } = build()
    harness.queueResult([{ contract: CONTRACT }])
    harness.queueResult([{ count: 0 }])
    harness.queueResult([])
    await item.offer(request(3n), PICTURE)
    const insert = queriesOf('insert')
    expect(insert).toHaveLength(1)
    expect(argsOf(insert[0], 'values')).toMatchObject({ reason: 'pinned', tokenNumber: '3' })
    expect(queriesOf('execute')).toHaveLength(0)
  })

  it('stores nothing for a pinned contract past the pinned bound, and proxies it instead', async () => {
    const { item } = build()
    harness.queueResult([{ contract: CONTRACT }])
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
    const { item, store } = build()
    const stat = await store.put(PICTURE.bytes)
    harness.queueResult([{ contentType: 'image/png', sha256: stat.sha256 }])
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
    harness.queueResult([{ contract: CONTRACT }])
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
