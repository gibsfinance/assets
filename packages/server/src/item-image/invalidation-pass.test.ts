import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Chain } from 'viem'
import { createDrizzleHarness } from '../db/__testing__/drizzle-harness'
import { METADATA_UPDATE_TOPIC, type RawLog } from './invalidation-events'
import {
  drizzleInvalidationStorage,
  invalidateStoredItems,
  ITEM_EVENT_BLOCK_RANGE,
  type InvalidationStorage,
} from './invalidation-pass'
import type { ItemStore } from './item-store'

const harness = createDrizzleHarness()
let databaseForTest: unknown = harness.db
vi.mock('../db/drizzle', () => ({ getDrizzle: () => databaseForTest }))
vi.mock('../image-store', () => ({ getImageStore: () => ({}) }))
let chainsForTest: () => Record<string, unknown> = () => ({})
vi.mock('../chains', () => ({ default: () => chainsForTest() }))

const CONTRACT = '0x00000000000000000000000000000000000000ab'
const word = (value: number) => value.toString(16).padStart(64, '0')
const metadataLog = (tokenNumber: number): RawLog => ({
  address: CONTRACT,
  topics: [METADATA_UPDATE_TOPIC],
  data: `0x${word(tokenNumber)}`,
})

/** Storage in memory: progress by chain, the stored contracts, and every forget call. */
function memoryStorage(progress: Record<number, number> = {}, stored = [{ chainId: 1, contract: CONTRACT }]) {
  const forgets: unknown[] = []
  const written: [number, number][] = []
  const storage: InvalidationStorage = {
    storedContracts: async () => stored,
    readProgress: async (chainId) => progress[chainId] ?? null,
    writeProgress: async (chainId, block) => {
      written.push([chainId, block])
      progress[chainId] = block
    },
    forget: async (chainId, invalidation) => {
      forgets.push({ chainId, ...invalidation })
    },
  }
  return { storage, forgets, written, progress }
}

/** A source with a head and logs keyed by the first block of each range. */
function sourceWith(head: number, logsByFromBlock: Record<number, RawLog[]> = {}, failFrom?: number) {
  const requests: { fromBlock: number; toBlock: number }[] = []
  return {
    requests,
    source: {
      headBlock: async () => head,
      logs: async ({ fromBlock, toBlock }: { fromBlock: number; toBlock: number }) => {
        requests.push({ fromBlock, toBlock })
        if (fromBlock === failFrom) throw new Error('node refused')
        return logsByFromBlock[fromBlock] ?? []
      },
    },
  }
}

const quietLog = () => {
  const messages: string[] = []
  return { messages, log: (message: string) => void messages.push(message) }
}

beforeEach(() => {
  harness.reset()
  databaseForTest = harness.db
})

describe('invalidateStoredItems', () => {
  it('starts a chain at the head on its first pass, and reads no logs', async () => {
    const { storage, written } = memoryStorage()
    const { source, requests } = sourceWith(500)
    await invalidateStoredItems({ storage, sourceFor: () => source, log: quietLog().log })
    expect(written).toEqual([[1, 500]])
    expect(requests).toEqual([])
  })

  it('forgets what the logs name, range by range, and moves progress to the end of each range', async () => {
    const { storage, forgets, written } = memoryStorage({ 1: 100 })
    const { source, requests } = sourceWith(100 + ITEM_EVENT_BLOCK_RANGE + 50, { 101: [metadataLog(7)] })
    await invalidateStoredItems({ storage, sourceFor: () => source, log: quietLog().log })
    expect(requests).toEqual([
      { fromBlock: 101, toBlock: 100 + ITEM_EVENT_BLOCK_RANGE },
      { fromBlock: 101 + ITEM_EVENT_BLOCK_RANGE, toBlock: 100 + ITEM_EVENT_BLOCK_RANGE + 50 },
    ])
    expect(forgets).toEqual([{ chainId: 1, contract: CONTRACT, tokenNumbers: [7n] }])
    expect(written).toEqual([
      [1, 100 + ITEM_EVENT_BLOCK_RANGE],
      [1, 100 + ITEM_EVENT_BLOCK_RANGE + 50],
    ])
  })

  it('keeps the progress of the last range read in full when a later read fails, and never throws', async () => {
    const { storage, written } = memoryStorage({ 1: 100 })
    const failFrom = 101 + ITEM_EVENT_BLOCK_RANGE
    const { source } = sourceWith(3000, {}, failFrom)
    const { messages, log } = quietLog()
    await expect(invalidateStoredItems({ storage, sourceFor: () => source, log })).resolves.toBeUndefined()
    expect(written).toEqual([[1, 100 + ITEM_EVENT_BLOCK_RANGE]])
    expect(messages).toEqual(['item invalidation: chain %d read failed, progress kept'])
  })

  it('keeps progress when the head cannot be read, and skips a chain it has no reader for', async () => {
    const { storage, written } = memoryStorage({ 1: 100, 2: 5 }, [
      { chainId: 1, contract: CONTRACT },
      { chainId: 2, contract: CONTRACT },
    ])
    const headFails = { headBlock: async () => Promise.reject(new Error('down')), logs: async () => [] }
    const { messages, log } = quietLog()
    await invalidateStoredItems({ storage, sourceFor: (chainId) => (chainId === 1 ? headFails : undefined), log })
    expect(written).toEqual([])
    expect(messages).toEqual([
      'item invalidation: chain %d read failed, progress kept',
      'item invalidation: chain %d has no reader, skipped',
    ])
  })

  it('logs and stops when the stored items cannot be listed', async () => {
    const storage = { ...memoryStorage().storage, storedContracts: async () => Promise.reject(new Error('no db')) }
    const { messages, log } = quietLog()
    await expect(invalidateStoredItems({ storage, sourceFor: () => undefined, log })).resolves.toBeUndefined()
    expect(messages).toEqual(['item invalidation: could not list stored items, skipped'])
  })
})

describe('drizzleInvalidationStorage', () => {
  const itemStore = () => {
    const forgetStoredItems = vi.fn(async () => 1)
    return { store: { forgetStoredItems } as unknown as ItemStore, forgetStoredItems }
  }

  it('lists the stored contracts grouped by chain and contract', async () => {
    harness.queueResult([{ chainId: 1, contract: CONTRACT }])
    harness.queueResult([{ chainId: 369, contract: CONTRACT }])
    const { store } = itemStore()
    expect(await drizzleInvalidationStorage(harness.db as never, store).storedContracts()).toEqual([
      { chainId: 1, contract: CONTRACT },
      { chainId: 369, contract: CONTRACT },
    ])
    expect(harness.queries.map((query) => query.steps.map((step) => step.method))[0]).toContain('groupBy')
  })

  it('reads progress as null when the chain has none, and as the stored block when it has one', async () => {
    const { store } = itemStore()
    const storage = drizzleInvalidationStorage(harness.db as never, store)
    harness.queueResult([])
    expect(await storage.readProgress(1)).toBeNull()
    harness.queueResult([{ block: 4242 }])
    expect(await storage.readProgress(1)).toBe(4242)
  })

  it('writes progress by inserting or moving the chain row', async () => {
    const { store } = itemStore()
    harness.queueResult([])
    await drizzleInvalidationStorage(harness.db as never, store).writeProgress(1, 9)
    const insert = harness.queries.find((query) => query.root === 'insert')
    expect(insert?.steps.map((step) => step.method)).toEqual(expect.arrayContaining(['values', 'onConflictDoUpdate']))
  })

  it('forgets a contract by its named tokens, or every item when none are named', async () => {
    const { store, forgetStoredItems } = itemStore()
    const storage = drizzleInvalidationStorage(harness.db as never, store)
    await storage.forget(1, { contract: CONTRACT, tokenNumbers: [3n] })
    await storage.forget(1, { contract: CONTRACT, tokenNumbers: null })
    expect(forgetStoredItems).toHaveBeenNthCalledWith(1, { chainId: 1, contract: CONTRACT, tokenNumbers: [3n] })
    expect(forgetStoredItems).toHaveBeenNthCalledWith(2, { chainId: 1, contract: CONTRACT, tokenNumbers: undefined })
  })
})

describe('chainLogSource', () => {
  it('reads the head and asks for logs of the event topics in one range, with the addresses named', async () => {
    const request = vi.fn(async (_request: unknown) => [metadataLog(1)])
    const client = { getBlockNumber: async () => 777n, request }
    vi.resetModules()
    vi.doMock('viem', async (importOriginal) => ({
      ...(await importOriginal<typeof import('viem')>()),
      createPublicClient: () => client,
    }))
    const { chainLogSource: fresh } = await import('./invalidation-pass')
    const chain = { id: 1, rpcUrls: { default: { http: ['https://rpc.example'] } } } as unknown as Chain
    const source = fresh(chain, 1000)
    expect(await source.headBlock()).toBe(777)
    expect(await source.logs({ fromBlock: 10, toBlock: 20, addresses: [CONTRACT] })).toEqual([metadataLog(1)])
    const params = request.mock.calls[0][0] as { params: [Record<string, unknown>] }
    expect(params.params[0]).toMatchObject({ fromBlock: '0xa', toBlock: '0x14', address: [CONTRACT] })
    expect((params.params[0].topics as string[][])[0]).toContain(METADATA_UPDATE_TOPIC)
    vi.doUnmock('viem')
  })
})

describe('invalidateStoredItemsAfterCollection', () => {
  it('reads a stored chain through its own RPC address, and logs a read that fails without throwing', async () => {
    chainsForTest = () => ({ one: { id: 1, rpcUrls: { default: { http: ['http://127.0.0.1:9'] } } } })
    // Chain 2 has stored items but no configured chain, so it is skipped while chain 1 is read.
    harness.queueResult([
      { chainId: 1, contract: CONTRACT },
      { chainId: 2, contract: CONTRACT },
    ])
    const { invalidateStoredItemsAfterCollection } = await import('./invalidation-pass')
    await expect(invalidateStoredItemsAfterCollection()).resolves.toBeUndefined()
    expect(harness.queries.some((query) => query.root === 'insert')).toBe(false)
  })

  it('logs and returns when the chains cannot be loaded, without throwing', async () => {
    chainsForTest = () => {
      throw new Error('chains unavailable')
    }
    const { invalidateStoredItemsAfterCollection } = await import('./invalidation-pass')
    await expect(invalidateStoredItemsAfterCollection()).resolves.toBeUndefined()
  })

  it('runs the pass over the database without throwing when a dependency fails', async () => {
    const { invalidateStoredItemsAfterCollection } = await import('./invalidation-pass')
    databaseForTest = {
      select: () => {
        throw new Error('database down')
      },
    }
    await expect(invalidateStoredItemsAfterCollection()).resolves.toBeUndefined()
  })
})

describe('sourceForChains', () => {
  it('gives a source for a configured chain and nothing for one that is not configured', async () => {
    const { sourceForChains } = await import('./invalidation-pass')
    const chain = { id: 1, rpcUrls: { default: { http: ['http://127.0.0.1:9'] } } } as never
    expect(sourceForChains([chain])(1)).toBeDefined()
    expect(sourceForChains([chain])(2)).toBeUndefined()
  })
})
