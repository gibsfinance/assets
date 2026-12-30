/**
 * @module item-image/chain-readers
 * The chain readers that item pictures and pins share. A chain is offered when viem knows it and it has an address
 * to read through. Its reader tries valve's proxy first (when valve serves the chain), then the operator's
 * `RPC_<id>` addresses, then viem's public address. Valve's served check is one module-level instance, so a chain
 * is probed once however many features ask.
 */
import type { Chain } from 'viem'
import config from '../../config'
import { fetchPublic } from '../server/url-guard'
import { createChainReader, type ContractReader } from './chain-reader'
import {
  chainEndpoints,
  createLeastRecentlyUsedCache,
  createValveServedCheck,
  isOfferedChain,
  ITEM_READER_CACHE_SIZE,
  overrideEndpoints,
  viemChainById,
} from './item-chain'

/** Whether valve's proxy serves a chain. The probe goes through the outbound guard, never the project fetch, which records a failed answer with its full address, and the valve address carries the key. */
const valveServedCheck = createValveServedCheck({
  valveKey: config.valveRpcKey,
  fetchImpl: fetchPublic as typeof fetch,
  now: Date.now,
})

/**
 * The chain with this id when viem knows it and it has an address to read through (see `isOfferedChain`). Answers
 * from the chain list alone, so a chain nobody can read is refused without any chain call.
 *
 * @param chainId The chain id.
 * @returns The chain, or undefined when it is not offered.
 */
export function offeredChain(chainId: number): Chain | undefined {
  const chain = viemChainById(chainId)
  return chain && isOfferedChain(chain, overrideEndpoints(chainId, process.env)) ? chain : undefined
}

/** The time and gas limits one reader applies to every read it makes. */
export type ChainReaderSettings = { timeoutMs: number; gasCap: bigint }

/**
 * A reader factory with its own cache of readers, one per chain id. A reader built while valve's answer was transient
 * is not kept, so the next answer after its time-to-live builds it again.
 *
 * @param settings The time and gas limits.
 * @returns The function that gives the reader for an offered chain.
 */
export function createChainReaders(settings: ChainReaderSettings): (chain: Chain) => Promise<ContractReader> {
  const readers = createLeastRecentlyUsedCache<number, ContractReader>(ITEM_READER_CACHE_SIZE)
  return async (chain) => {
    const existing = readers.get(chain.id)
    if (existing) return existing
    const overrides = overrideEndpoints(chain.id, process.env)
    const valveAnswer = await valveServedCheck(chain.id)
    const http = chainEndpoints({
      chain,
      valveKey: config.valveRpcKey,
      valveServes: valveAnswer === 'served',
      overrides,
    })
    const reader = createChainReader({
      chain: { ...chain, rpcUrls: { ...chain.rpcUrls, default: { ...chain.rpcUrls.default, http } } },
      timeoutMs: settings.timeoutMs,
      gasCap: settings.gasCap,
      trustedUrls: overrides,
    })
    if (valveAnswer !== 'transient') readers.set(chain.id, reader)
    return reader
  }
}
