/**
 * @module item-image/item-chain
 * Which chains item pictures can be read on, and through which RPC addresses. Any chain viem knows can be read.
 * The RPC addresses for a chain are, in order: valve.city's keyed proxy (when VALVE_RPC_KEY is set and the proxy
 * serves the chain), the chain's `RPC_<id>` setting, and viem's public address. Pure helpers here; the probe and
 * the reader cache take their clock and fetch as arguments.
 */
import * as net from 'node:net'
import * as viemChains from 'viem/chains'
import type { Chain } from 'viem'
import { rpcEndpointUrls } from '@gibs/utils'
import { isPrivateAddress } from '../server/url-guard'

/** The host of valve.city's keyed RPC proxy. The key is the path segment after `/rpc/`. */
export const VALVE_RPC_HOST = 'https://one.valve.city'

/**
 * Chains valve's proxy is known to serve. It orders the chain list only; reads use the live probe.
 * shortcut: a fixed list, not a read of what the key may use (no route lists a key's chains), upgrade if valve adds one.
 */
export const VALVE_SERVED_CHAIN_IDS: readonly number[] = [1, 10, 56, 137, 146, 369, 943, 8453, 42161, 43114, 11155111]

/** How long a definite probe answer (served, or not served) is remembered, in milliseconds. */
export const VALVE_PROBE_TTL_MS = 3 * 60 * 60 * 1000

/** How long a transient probe failure (timeout, 429, 5xx, network error) is remembered, in milliseconds. */
export const VALVE_TRANSIENT_TTL_MS = 60 * 1000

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

/** Host names that point at this machine, which an address check on the name alone would miss. */
const LOCAL_HOST_NAME = /^(localhost|.*\.localhost)$/i

/**
 * Whether a viem default RPC address may be used. It must be https, and its host must not be loopback, private or
 * link-local. A host name passes here and is checked again when each connection opens.
 *
 * @param address The address.
 * @returns True when the address may be used.
 */
export function isPublicRpcAddress(address: string): boolean {
  const url = new URL(address)
  if (url.protocol !== 'https:') return false
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (LOCAL_HOST_NAME.test(host)) return false
  if (net.isIP(host) === 0) return true
  return !isPrivateAddress(host)
}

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
 * The viem default addresses of a chain that may be used. A local chain's default, such as a loopback node, is
 * left out.
 *
 * @param chain The chain.
 * @returns The usable default addresses.
 */
export const publicDefaultEndpoints = (chain: Chain): string[] => chain.rpcUrls.default.http.filter(isPublicRpcAddress)

/**
 * Whether a chain can be read without valve: it has an operator `RPC_<id>` address or a usable public default.
 * A chain that fails this is not offered at all.
 *
 * @param chain The chain.
 * @param overrides The chain's `RPC_<id>` addresses.
 * @returns True when the chain is offered.
 */
export const isOfferedChain = (chain: Chain, overrides: readonly string[]): boolean =>
  overrides.length > 0 || publicDefaultEndpoints(chain).length > 0

/**
 * The RPC addresses to read one chain through, in order, without repeats. Valve comes first only when its key is
 * set and it serves the chain. Operator addresses are kept as given; viem's defaults are filtered.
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
  return [...new Set([...valve, ...input.overrides, ...publicDefaultEndpoints(input.chain)])]
}

/**
 * What valve's proxy said about one chain. `served` and `not-served` are definite and remembered for the long
 * time-to-live; `transient` is a failure that may pass and is remembered for the short one.
 */
export type ValveProbeAnswer = 'served' | 'not-served' | 'transient'

/** The refusals valve gives for a chain it does not serve, matched in the answer text. */
const DEFINITE_REFUSAL = /Unsupported chain|Network not enabled for this key/

/**
 * Asks valve's proxy for the chain id of one chain. Never throws and never reports the address: a failure is
 * `transient`, and the error text is not kept.
 *
 * @param input The valve key, the chain id and the fetch to use.
 * @returns What valve's proxy answered.
 */
export async function probeValveChain(input: {
  valveKey: string
  chainId: number
  fetchImpl: typeof fetch
}): Promise<ValveProbeAnswer> {
  try {
    const response = await input.fetchImpl(valveEndpoint(input.valveKey, input.chainId), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
      signal: AbortSignal.timeout(VALVE_PROBE_TIMEOUT_MS),
    })
    if (response.status === 429 || response.status >= 500) return 'transient'
    const text = await response.text()
    if (DEFINITE_REFUSAL.test(text)) return 'not-served'
    if (!response.ok) return 'transient'
    const body = JSON.parse(text) as { result?: unknown }
    return body.result === `0x${input.chainId.toString(16)}` ? 'served' : 'transient'
  } catch {
    return 'transient'
  }
}

/** Answers what valve's proxy says about a chain, probing at most once at a time per chain. */
export type ValveServedCheck = (chainId: number) => Promise<ValveProbeAnswer>

/**
 * A remembering check of valve's proxy. Concurrent calls for one chain share one probe. Answers are kept per chain
 * id: definite ones for `ttlMs`, transient ones for `transientTtlMs`. With no key it answers `not-served` and
 * probes nothing. Callers only pass chain ids viem knows, so the memory is bounded by that list.
 *
 * @param input The valve key, the fetch, the clock and the time-to-live values.
 * @returns The check.
 */
export function createValveServedCheck(input: {
  valveKey: string | undefined
  fetchImpl: typeof fetch
  now: () => number
  ttlMs?: number
  transientTtlMs?: number
}): ValveServedCheck {
  const definiteTtlMs = input.ttlMs ?? VALVE_PROBE_TTL_MS
  const transientTtlMs = input.transientTtlMs ?? VALVE_TRANSIENT_TTL_MS
  const answers = new Map<number, { answer: ValveProbeAnswer; checkedAt: number }>()
  const probing = new Map<number, Promise<ValveProbeAnswer>>()
  const ttlOf = (answer: ValveProbeAnswer): number => (answer === 'transient' ? transientTtlMs : definiteTtlMs)
  return async (chainId) => {
    const { valveKey } = input
    // No key, no probe: valve cannot serve a chain without one.
    if (valveKey === undefined) return 'not-served'
    const known = answers.get(chainId)
    if (known && input.now() - known.checkedAt < ttlOf(known.answer)) return known.answer
    const inFlight = probing.get(chainId)
    if (inFlight) return inFlight
    const probe = probeValveChain({ valveKey, chainId, fetchImpl: input.fetchImpl })
      .then((answer) => {
        answers.set(chainId, { answer, checkedAt: input.now() })
        return answer
      })
      .finally(() => probing.delete(chainId))
    probing.set(chainId, probe)
    return probe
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
 * viem's chains by name. Each id appears once. A chain with no usable address (see `isOfferedChain`) is left out.
 *
 * @param env The environment, for the `RPC_<id>` settings.
 * @returns The list.
 */
export function itemChainList(env: NodeJS.ProcessEnv = process.env): ItemChainSummary[] {
  const byId = new Map<number, Chain>()
  for (const chain of VIEM_CHAINS) if (!byId.has(chain.id)) byId.set(chain.id, chain)
  for (const [chainId, chain] of byId) if (!isOfferedChain(chain, overrideEndpoints(chainId, env))) byId.delete(chainId)
  const rank = (chainId: number): number => {
    const index = VALVE_SERVED_CHAIN_IDS.indexOf(chainId)
    return index === -1 ? VALVE_SERVED_CHAIN_IDS.length : index
  }
  return [...byId.values()]
    .sort((left, right) => rank(left.id) - rank(right.id) || left.name.localeCompare(right.name))
    .map((chain) => ({ id: chain.id, name: chain.name, testnet: chain.testnet === true }))
}
