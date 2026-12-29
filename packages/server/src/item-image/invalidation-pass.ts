/**
 * @module item-image/invalidation-pass
 * The collector's pass that forgets stored item pictures a chain's events made stale. For each chain with stored
 * items it reads the event logs since the last checked block, for those contracts only, and forgets what the
 * events name (see `invalidation-events.ts`). A first pass starts at the head, so no history is scanned. A failed
 * read keeps the progress of the last range that was read in full, and never fails the collection pass.
 */
import { createPublicClient, fallback, http, type Chain, toHex } from 'viem'
import { eq } from 'drizzle-orm'
import { getDrizzle, type DrizzleDB } from '../db/drizzle'
import * as s from '../db/schema'
import { log } from '../logger'
import {
  blockRanges,
  chunks,
  INVALIDATION_TOPICS,
  invalidationsFor,
  type ContractInvalidation,
  type RawLog,
} from './invalidation-events'
import { itemStore, type ItemStore } from './item-store'

/** Blocks read in one log request. */
export const ITEM_EVENT_BLOCK_RANGE = 1000

/** Contracts named in one log request. Nodes limit the length of an address list. */
export const ITEM_EVENT_ADDRESS_CHUNK = 200

/** Most blocks one pass reads per chain. A longer backlog is read over later passes. */
export const ITEM_EVENT_MAX_BLOCKS_PER_PASS = 10_000

/** Time one node call may take, in milliseconds. */
export const ITEM_EVENT_TIMEOUT_MS = 10_000

/** One chain's log reads. Tests pass fakes. */
export interface ChainLogSource {
  headBlock: () => Promise<number>
  logs: (range: { fromBlock: number; toBlock: number; addresses: readonly string[] }) => Promise<RawLog[]>
}

/** What the pass keeps between runs, and what it forgets. Tests pass fakes. */
export interface InvalidationStorage {
  storedContracts: () => Promise<{ chainId: number; contract: string }[]>
  readProgress: (chainId: number) => Promise<number | null>
  writeProgress: (chainId: number, block: number) => Promise<void>
  forget: (chainId: number, invalidation: ContractInvalidation) => Promise<void>
}

/** The parts the pass needs. */
export interface InvalidationPassDependencies {
  storage: InvalidationStorage
  sourceFor: (chainId: number) => ChainLogSource | undefined
  log: (message: string, ...values: unknown[]) => void
}

/**
 * Reads the logs of one chain's stored contracts from the last checked block, and forgets what they name.
 * Progress moves only after a range has been read and its pictures forgotten.
 *
 * @param chainId The chain.
 * @param contracts Lowercase addresses of the chain's contracts with stored items.
 * @param dependencies The storage, the chain's source and the log.
 */
async function scanChain(
  chainId: number,
  contracts: ReadonlySet<string>,
  { storage, sourceFor, log: write }: InvalidationPassDependencies,
): Promise<void> {
  const source = sourceFor(chainId)
  if (!source) return write('item invalidation: chain %d has no reader, skipped', chainId)
  const head = await source.headBlock()
  const progress = await storage.readProgress(chainId)
  if (progress === null) return storage.writeProgress(chainId, head)
  const toBlock = Math.min(head, progress + ITEM_EVENT_MAX_BLOCKS_PER_PASS)
  for (const range of blockRanges(progress + 1, toBlock, ITEM_EVENT_BLOCK_RANGE)) {
    for (const addresses of chunks([...contracts], ITEM_EVENT_ADDRESS_CHUNK)) {
      const logs = await source.logs({ ...range, addresses })
      for (const invalidation of invalidationsFor(logs, contracts)) {
        await storage.forget(chainId, invalidation)
      }
    }
    await storage.writeProgress(chainId, range.toBlock)
  }
}

/**
 * Forgets the stored item pictures that the event logs of every chain with stored items make stale. Each chain is
 * read on its own: one chain's failure is logged and the rest run. It never throws.
 *
 * @param dependencies See {@link InvalidationPassDependencies}.
 */
export async function invalidateStoredItems(dependencies: InvalidationPassDependencies): Promise<void> {
  const { storage, log: write } = dependencies
  let stored: { chainId: number; contract: string }[]
  try {
    stored = await storage.storedContracts()
  } catch {
    return write('item invalidation: could not list stored items, skipped')
  }
  const byChain = new Map<number, Set<string>>()
  for (const row of stored) {
    byChain.set(row.chainId, (byChain.get(row.chainId) ?? new Set<string>()).add(row.contract))
  }
  for (const [chainId, contracts] of byChain) {
    await scanChain(chainId, contracts, dependencies).catch(() =>
      write('item invalidation: chain %d read failed, progress kept', chainId),
    )
  }
}

/**
 * A chain's log source over its public RPC addresses. An error is never passed on, because an address can carry
 * a key; the caller logs only the chain.
 *
 * @param chain The chain.
 * @param timeoutMs Time one node call may take.
 * @returns The source.
 */
export function chainLogSource(chain: Chain, timeoutMs: number): ChainLogSource {
  const client = createPublicClient({
    chain,
    ccipRead: false,
    transport: fallback(chain.rpcUrls.default.http.map((url) => http(url, { timeout: timeoutMs, retryCount: 0 }))),
  })
  return {
    headBlock: async () => Number(await client.getBlockNumber()),
    logs: async ({ fromBlock, toBlock, addresses }) =>
      (await client.request({
        method: 'eth_getLogs',
        params: [
          {
            fromBlock: toHex(fromBlock),
            toBlock: toHex(toBlock),
            address: addresses as `0x${string}`[],
            topics: [[...INVALIDATION_TOPICS]],
          },
        ],
      })) as RawLog[],
  }
}

/**
 * The storage over the database and the item store.
 *
 * @param database The database.
 * @param store The item store whose rows are forgotten.
 * @returns The storage.
 */
export function drizzleInvalidationStorage(database: DrizzleDB, store: ItemStore): InvalidationStorage {
  return {
    async storedContracts() {
      const stored = await database
        .select({ chainId: s.itemImage.chainId, contract: s.itemImage.contract })
        .from(s.itemImage)
        .groupBy(s.itemImage.chainId, s.itemImage.contract)
      // A pinned contract is watched before any of its items is stored, so its first picture is not left stale.
      const pinned = await database
        .select({ chainId: s.itemPinnedContract.chainId, contract: s.itemPinnedContract.contract })
        .from(s.itemPinnedContract)
      return [...stored, ...pinned]
    },
    async readProgress(chainId) {
      const [row] = await database
        .select({ block: s.itemEventProgress.lastCheckedBlock })
        .from(s.itemEventProgress)
        .where(eq(s.itemEventProgress.chainId, chainId))
        .limit(1)
      return row?.block ?? null
    },
    async writeProgress(chainId, block) {
      await database
        .insert(s.itemEventProgress)
        .values({ chainId, lastCheckedBlock: block })
        .onConflictDoUpdate({ target: [s.itemEventProgress.chainId], set: { lastCheckedBlock: block } })
    },
    async forget(chainId, invalidation) {
      await store.forgetStoredItems({
        chainId,
        contract: invalidation.contract,
        tokenNumbers: invalidation.tokenNumbers ?? undefined,
      })
    },
  }
}

/**
 * The collector's entry point: the pass over the configured chains, the database and the process's item store.
 * It never throws, so a failure here cannot fail the collection pass.
 */
export async function invalidateStoredItemsAfterCollection(): Promise<void> {
  try {
    const { default: loadChains } = await import('../chains')
    const chains = Object.values(loadChains())
    await invalidateStoredItems({
      storage: drizzleInvalidationStorage(getDrizzle(), itemStore()),
      sourceFor: sourceForChains(chains),
      log,
    })
  } catch {
    log('item invalidation: pass could not start, skipped')
  }
}

/**
 * Finds a configured chain's log source, for the pass to read.
 *
 * @param chains The configured chains.
 * @returns A lookup by chain id: the source, or undefined when the chain is not configured.
 */
export function sourceForChains(chains: readonly Chain[]): (chainId: number) => ChainLogSource | undefined {
  return (chainId) => {
    const chain = chains.find((candidate) => candidate.id === chainId)
    return chain ? chainLogSource(chain, ITEM_EVENT_TIMEOUT_MS) : undefined
  }
}
