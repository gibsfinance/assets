import { describe, expect, it, vi } from 'vitest'
import { base, mainnet, sepolia } from 'viem/chains'
import {
  chainEndpoints,
  createLeastRecentlyUsedCache,
  createValveServedCheck,
  itemChainList,
  overrideEndpoints,
  probeValveChain,
  valveEndpoint,
  viemChainById,
  VALVE_PROBE_TTL_MS,
} from './item-chain'

const KEY = 'test-key-7f3a'

/** A fetch that answers with the given JSON body. */
const answering = (body: unknown, status = 200) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

describe('viemChainById', () => {
  it('finds a chain viem knows, testnets included, and no chain for an unknown id', () => {
    expect(viemChainById(1)?.name).toBe(mainnet.name)
    expect(viemChainById(11155111)?.id).toBe(sepolia.id)
    expect(viemChainById(987654321)).toBeUndefined()
  })
})

describe('valveEndpoint', () => {
  it('builds the keyed proxy address for a chain', () => {
    expect(valveEndpoint(KEY, 8453)).toBe(`https://one.valve.city/rpc/${KEY}/evm/8453`)
  })
})

describe('overrideEndpoints', () => {
  it('reads the RPC_<id> setting, comma separated, with weights stripped', () => {
    const env = { RPC_5: 'https://a.example|2,https://b.example' } as NodeJS.ProcessEnv
    expect(overrideEndpoints(5, env)).toEqual(['https://a.example', 'https://b.example'])
  })

  it('is empty when the setting is not set', () => {
    expect(overrideEndpoints(5, {} as NodeJS.ProcessEnv)).toEqual([])
  })
})

describe('chainEndpoints', () => {
  const chain = base
  const publicDefault = base.rpcUrls.default.http[0]

  it('puts valve first when its key is set and it serves the chain', () => {
    const endpoints = chainEndpoints({ chain, valveKey: KEY, valveServes: true, overrides: ['https://r.example'] })
    expect(endpoints).toEqual([valveEndpoint(KEY, 8453), 'https://r.example', publicDefault])
  })

  it('leaves valve out when it does not serve the chain', () => {
    const endpoints = chainEndpoints({ chain, valveKey: KEY, valveServes: false, overrides: [] })
    expect(endpoints).toEqual([publicDefault])
  })

  it('leaves valve out when no key is set, even if it is said to serve the chain', () => {
    const endpoints = chainEndpoints({ chain, valveKey: undefined, valveServes: true, overrides: [] })
    expect(endpoints).toEqual([publicDefault])
  })

  it('does not repeat an address', () => {
    const endpoints = chainEndpoints({ chain, valveKey: undefined, valveServes: false, overrides: [publicDefault] })
    expect(endpoints).toEqual([publicDefault])
  })
})

describe('probeValveChain', () => {
  it('is served when the proxy answers with the chain id in hex', async () => {
    const fetchImpl = answering({ jsonrpc: '2.0', id: 1, result: '0x2105' })
    expect(await probeValveChain({ valveKey: KEY, chainId: 8453, fetchImpl })).toBe(true)
    expect(fetchImpl).toHaveBeenCalledWith(valveEndpoint(KEY, 8453), expect.objectContaining({ method: 'POST' }))
  })

  it('is not served when the answer names another chain', async () => {
    expect(await probeValveChain({ valveKey: KEY, chainId: 8453, fetchImpl: answering({ result: '0x1' }) })).toBe(false)
  })

  it('is not served when the proxy answers with an error status', async () => {
    expect(await probeValveChain({ valveKey: KEY, chainId: 8453, fetchImpl: answering({}, 404) })).toBe(false)
  })

  it('is not served, and does not throw or name the address, when the request fails', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error(`failed for ${valveEndpoint(KEY, 8453)}`)
    }) as unknown as typeof fetch
    expect(await probeValveChain({ valveKey: KEY, chainId: 8453, fetchImpl })).toBe(false)
  })
})

describe('createValveServedCheck', () => {
  it('remembers an answer for the time-to-live, then probes again', async () => {
    let clock = 0
    const fetchImpl = answering({ result: '0x1' })
    const check = createValveServedCheck({ valveKey: KEY, fetchImpl, now: () => clock })
    expect(await check(1)).toBe(true)
    clock = VALVE_PROBE_TTL_MS - 1
    expect(await check(1)).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    clock = VALVE_PROBE_TTL_MS
    expect(await check(1)).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })
})

describe('createValveServedCheck without a key', () => {
  it('answers false and sends no request', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch
    const check = createValveServedCheck({ valveKey: undefined, fetchImpl, now: () => 0 })
    expect(await check(1)).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('createLeastRecentlyUsedCache', () => {
  it('drops the least recently used entry past its capacity', () => {
    const cache = createLeastRecentlyUsedCache<number, string>(2)
    cache.set(1, 'a')
    cache.set(2, 'b')
    expect(cache.get(1)).toBe('a')
    cache.set(3, 'c')
    expect(cache.get(2)).toBeUndefined()
    expect(cache.get(1)).toBe('a')
    expect(cache.get(3)).toBe('c')
  })

  it('does not drop anything when a key is written again', () => {
    const cache = createLeastRecentlyUsedCache<number, string>(2)
    cache.set(1, 'a')
    cache.set(2, 'b')
    cache.set(2, 'B')
    expect(cache.get(1)).toBe('a')
    expect(cache.get(2)).toBe('B')
  })

  it('answers undefined for a key it never held', () => {
    expect(createLeastRecentlyUsedCache<number, string>(1).get(9)).toBeUndefined()
  })
})

describe('itemChainList', () => {
  const list = itemChainList()

  it('lists the valve-served chains first, in their fixed order', () => {
    expect(list.slice(0, 3).map((chain) => chain.id)).toEqual([1, 10, 56])
  })

  it('names each chain once and marks testnets', () => {
    const ids = list.map((chain) => chain.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(list.find((chain) => chain.id === 11155111)?.testnet).toBe(true)
    expect(list.find((chain) => chain.id === 1)?.testnet).toBe(false)
  })
})
