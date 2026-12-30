/**
 * @module item-image/item-chain
 * Which chains item pictures can be read on, and through which RPC addresses. Any chain viem knows can be read.
 * The RPC addresses for a chain are, in order: valve.city's keyed proxy (when VALVE_RPC_KEY is set and the proxy
 * serves the chain), the chain's `RPC_<id>` setting, and viem's public address. Pure helpers here; the probe and
 * the reader cache take their clock and fetch as arguments.
 */
import * as viemChains from 'viem/chains'
import type { Chain } from 'viem'
import { rpcEndpointUrls } from '@gibs/utils'

/** The host of valve.city's keyed RPC proxy. The key is the path segment after `/rpc/`. */
export const VALVE_RPC_HOST = 'https://one.valve.city'

/**
 * Chains valve's proxy is known to serve. It orders the chain list only; reads use the live probe.
 * shortcut: a fixed list, not a read of what the key may use (no route lists a key's chains), upgrade if valve adds one.
 */
export const VALVE_SERVED_CHAIN_IDS: readonly number[] = [1, 10, 56, 137, 146, 369, 943, 8453, 42161, 43114, 11155111]

/** How long a probe answer is remembered, in milliseconds. */
export const VALVE_PROBE_TTL_MS = 3 * 60 * 60 * 1000

/** Time one probe may take, in milliseconds. */
export const VALVE_PROBE_TIMEOUT_MS = 5000

/** Chain readers kept at once. The least recently used is dropped past this. */
export const ITEM_READER_CACHE_SIZE = 64

/** A chain as the item chain list names it. */
export type ItemChainSummary = { id: number; name: string; testnet: boolean }

const isViemChain = (value: unknown): value is Chain =>
  typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'number' && 'rpcUrls' in value

const VIEM_CHAINS: readonly Chain[] = Object.values(viemChains).filter(isViemChain)

/**
 * The viem chain with this id. viem lists some chains under one id twice, so the first one wins.
 *
 * @param chainId The chain id.
 * @returns The chain, or undefined when viem does not know the id.
 */
export function viemChainById(chainId: number): Chain | undefined {
  return VIEM_CHAINS.find((chain) => chain.id === chainId)
}

/**
 * The valve.city address for one chain. Logs and errors must never carry it, because it holds the key.
 *
 * @param valveKey The valve key.
 * @param chainId The chain id.
 * @returns The RPC address.
 */
export const valveEndpoint = (valveKey: string, chainId: number): string =>
  `${VALVE_RPC_HOST}/rpc/${valveKey}/evm/${chainId}`

/**
 * The RPC addresses named by a chain's `RPC_<id>` setting: comma separated, with a `|<weight>` suffix stripped.
 *
 * @param chainId The chain id.
 * @param env The environment.
 * @returns The addresses, in the order given.
 */
export function overrideEndpoints(chainId: number, env: NodeJS.ProcessEnv): string[] {
  const specs = env[`RPC_${chainId}`]?.split(',').filter(Boolean) ?? []
  return rpcEndpointUrls(specs)
}

/**
 * The RPC addresses to read one chain through, in order, without repeats. Valve comes first only when its key is
 * set and it serves the chain.
 *
 * @param input The chain, the valve key, whether valve serves the chain, and the `RPC_<id>` addresses.
 * @returns The addresses.
 */
export function chainEndpoints(input: {
  chain: Chain
  valveKey: string | undefined
  valveServes: boolean
  overrides: readonly string[]
}): string[] {
  const valve = input.valveKey && input.valveServes ? [valveEndpoint(input.valveKey, input.chain.id)] : []
  const publicDefault = input.chain.rpcUrls.default.http
  return [...new Set([...valve, ...input.overrides, ...publicDefault])]
}

/**
 * Asks valve's proxy for the chain id of one chain. Served means it answers with that id. Never throws and never
 * reports the address: a failure is simply not served.
 *
 * @param input The valve key, the chain id and the fetch to use.
 * @returns Whether valve's proxy serves the chain.
 */
export async function probeValveChain(input: {
  valveKey: string
  chainId: number
  fetchImpl: typeof fetch
}): Promise<boolean> {
  try {
    const response = await input.fetchImpl(valveEndpoint(input.valveKey, input.chainId), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
      signal: AbortSignal.timeout(VALVE_PROBE_TIMEOUT_MS),
    })
    if (!response.ok) return false
    const body = (await response.json()) as { result?: unknown }
    return body.result === `0x${input.chainId.toString(16)}`
  } catch {
    return false
  }
}

/** Answers whether valve's proxy serves a chain, probing at most once per chain per time-to-live. */
export type ValveServedCheck = (chainId: number) => Promise<boolean>

/**
 * A remembering check of valve's proxy. The answers are kept for `ttlMs`, per chain id. Callers only pass chain ids
 * viem knows, so the memory is bounded by that list.
 *
 * @param input The valve key, the fetch, the clock and the time-to-live.
 * @returns The check.
 */
export function createValveServedCheck(input: {
  valveKey: string | undefined
  fetchImpl: typeof fetch
  now: () => number
  ttlMs?: number
}): ValveServedCheck {
  const ttlMs = input.ttlMs ?? VALVE_PROBE_TTL_MS
  const answers = new Map<number, { served: boolean; checkedAt: number }>()
  return async (chainId) => {
    const { valveKey } = input
    // No key, no probe: valve cannot serve a chain without one.
    if (valveKey === undefined) return false
    const known = answers.get(chainId)
    if (known && input.now() - known.checkedAt < ttlMs) return known.served
    const served = await probeValveChain({ valveKey, chainId, fetchImpl: input.fetchImpl })
    answers.set(chainId, { served, checkedAt: input.now() })
    return served
  }
}

/** A least recently used cache of a fixed size. */
export interface LeastRecentlyUsedCache<K, V> {
  get(key: K): V | undefined
  set(key: K, value: V): void
}

/**
 * A least recently used cache. A read or a write makes its entry the newest; past `capacity` the oldest is dropped.
 *
 * @param capacity The most entries kept.
 * @returns The cache.
 */
export function createLeastRecentlyUsedCache<K, V>(capacity: number): LeastRecentlyUsedCache<K, V> {
  const entries = new Map<K, V>()
  return {
    get(key) {
      if (!entries.has(key)) return undefined
      const value = entries.get(key) as V
      entries.delete(key)
      entries.set(key, value)
      return value
    },
    set(key, value) {
      entries.delete(key)
      entries.set(key, value)
      const oldest = entries.keys().next()
      if (entries.size > capacity && !oldest.done) entries.delete(oldest.value)
    },
  }
}

/**
 * The chains item pictures can be read on: the valve-served ones first, in their fixed order, then the rest of
 * viem's chains by name. Each id appears once.
 *
 * @returns The list.
 */
export function itemChainList(): ItemChainSummary[] {
  const byId = new Map<number, Chain>()
  for (const chain of VIEM_CHAINS) if (!byId.has(chain.id)) byId.set(chain.id, chain)
  const rank = (chainId: number): number => {
    const index = VALVE_SERVED_CHAIN_IDS.indexOf(chainId)
    return index === -1 ? VALVE_SERVED_CHAIN_IDS.length : index
  }
  return [...byId.values()]
    .sort((left, right) => rank(left.id) - rank(right.id) || left.name.localeCompare(right.name))
    .map((chain) => ({ id: chain.id, name: chain.name, testnet: chain.testnet === true }))
}
