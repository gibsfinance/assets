import { describe, expect, it, vi } from 'vitest'
import { base, mainnet, sepolia } from 'viem/chains'
import {
  chainEndpoints,
  createLeastRecentlyUsedCache,
  createValveServedCheck,
  isPublicRpcAddress,
  itemChainList,
  overrideEndpoints,
  probeValveChain,
  valveEndpoint,
  viemChainById,
  VALVE_PROBE_TTL_MS,
  VALVE_TRANSIENT_TTL_MS,
} from './item-chain'

const KEY = 'test-key-7f3a'

/** A fetch that answers with the given JSON body. */
const answering = (body: unknown, status = 200) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

/** A fetch that answers each call in turn with the given body (text or JSON) and status. */
const fetchSequence = (...answers: [unknown, number][]) => {
  const queue = [...answers]
  return vi.fn(async () => {
    const [body, status] = queue.shift() ?? [{}, 500]
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
  }) as unknown as typeof fetch
}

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

describe('isPublicRpcAddress', () => {
  it('keeps an https address on a public name or public address', () => {
    expect(isPublicRpcAddress('https://rpc.example')).toBe(true)
    expect(isPublicRpcAddress('https://8.8.8.8')).toBe(true)
  })

  it('drops a plain http address', () => {
    expect(isPublicRpcAddress('http://rpc.example')).toBe(false)
  })

  it('drops loopback, localhost, private and link-local hosts', () => {
    for (const address of [
      'https://127.0.0.1:8545',
      'https://localhost:8545',
      'https://node.localhost',
      'https://10.0.0.5',
      'https://169.254.169.254',
      'https://[fd00::1]',
    ]) {
      expect(isPublicRpcAddress(address)).toBe(false)
    }
  })
})

describe('chainEndpoints', () => {
  const chain = base
  const publicDefault = base.rpcUrls.default.http[0]

  it('drops a local default and keeps the operator address as given', () => {
    const local = { ...base, rpcUrls: { default: { http: ['http://127.0.0.1:8545'] } } }
    const endpoints = chainEndpoints({
      chain: local as unknown as typeof base,
      valveKey: undefined,
      valveServes: false,
      overrides: ['http://10.0.0.5:8545'],
    })
    expect(endpoints).toEqual(['http://10.0.0.5:8545'])
  })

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
    expect(await probeValveChain({ valveKey: KEY, chainId: 8453, fetchImpl })).toBe('served')
    expect(fetchImpl).toHaveBeenCalledWith(valveEndpoint(KEY, 8453), expect.objectContaining({ method: 'POST' }))
  })

  it('is transient when the answer names another chain', async () => {
    expect(await probeValveChain({ valveKey: KEY, chainId: 8453, fetchImpl: answering({ result: '0x1' }) })).toBe(
      'transient',
    )
  })

  it('is not served when the proxy says the chain is unsupported, in any status', async () => {
    const body = { jsonrpc: '2.0', error: { code: -32601, message: 'Unsupported chain' } }
    expect(await probeValveChain({ valveKey: KEY, chainId: 8453, fetchImpl: answering(body, 400) })).toBe('not-served')
  })

  it('is not served when the network is not enabled for the key', async () => {
    const fetchImpl = answering('Network not enabled for this key', 403)
    expect(await probeValveChain({ valveKey: KEY, chainId: 8453, fetchImpl })).toBe('not-served')
  })

  it('is transient for a rate limit, a server error, or a plain not-found', async () => {
    expect(await probeValveChain({ valveKey: KEY, chainId: 8453, fetchImpl: answering({}, 429) })).toBe('transient')
    expect(await probeValveChain({ valveKey: KEY, chainId: 8453, fetchImpl: answering({}, 503) })).toBe('transient')
    expect(await probeValveChain({ valveKey: KEY, chainId: 8453, fetchImpl: answering({}, 404) })).toBe('transient')
  })

  it('is transient, and does not throw or name the address, when the request fails', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error(`failed for ${valveEndpoint(KEY, 8453)}`)
    }) as unknown as typeof fetch
    expect(await probeValveChain({ valveKey: KEY, chainId: 8453, fetchImpl })).toBe('transient')
  })
})

describe('createValveServedCheck', () => {
  it('remembers a served answer for the time-to-live, then probes again', async () => {
    let clock = 0
    const fetchImpl = answering({ result: '0x1' })
    const check = createValveServedCheck({ valveKey: KEY, fetchImpl, now: () => clock })
    expect(await check(1)).toBe('served')
    clock = VALVE_PROBE_TTL_MS - 1
    expect(await check(1)).toBe('served')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    clock = VALVE_PROBE_TTL_MS
    expect(await check(1)).toBe('served')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('shares one probe between twenty concurrent calls for one chain', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const fetchImpl = vi.fn(async () => {
      await gate
      return new Response(JSON.stringify({ result: '0x1' }), { status: 200 })
    }) as unknown as typeof fetch
    const check = createValveServedCheck({ valveKey: KEY, fetchImpl, now: () => 0 })
    const answers = Promise.all(Array.from({ length: 20 }, () => check(1)))
    release()
    expect(await answers).toEqual(Array.from({ length: 20 }, () => 'served'))
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('retries a transient failure after sixty seconds, but not a definite answer', async () => {
    let clock = 0
    const fetchImpl = fetchSequence(
      [{}, 503],
      [{ result: '0x1' }, 200],
      [{ error: { message: 'Unsupported chain' } }, 400],
    )
    const check = createValveServedCheck({ valveKey: KEY, fetchImpl, now: () => clock })
    expect(await check(1)).toBe('transient')
    clock = VALVE_TRANSIENT_TTL_MS - 1
    expect(await check(1)).toBe('transient')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    clock = VALVE_TRANSIENT_TTL_MS
    expect(await check(1)).toBe('served')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(await check(2)).toBe('not-served')
    clock = VALVE_PROBE_TTL_MS - 1
    expect(await check(2)).toBe('not-served')
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })
})

describe('createValveServedCheck without a key', () => {
  it('answers not served and sends no request', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch
    const check = createValveServedCheck({ valveKey: undefined, fetchImpl, now: () => 0 })
    expect(await check(1)).toBe('not-served')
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

  it('leaves out a local chain with no override, and keeps it with an RPC override', () => {
    expect(viemChainById(1337)).toBeDefined()
    expect(viemChainById(31337)).toBeDefined()
    const ids = itemChainList({} as NodeJS.ProcessEnv).map((chain) => chain.id)
    expect(ids).not.toContain(1337)
    expect(ids).not.toContain(31337)
    const withOverride = itemChainList({ RPC_31337: 'https://rpc.example' } as NodeJS.ProcessEnv).map(
      (chain) => chain.id,
    )
    expect(withOverride).toContain(31337)
  })

  it('names each chain once and marks testnets', () => {
    const ids = list.map((chain) => chain.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(list.find((chain) => chain.id === 11155111)?.testnet).toBe(true)
    expect(list.find((chain) => chain.id === 1)?.testnet).toBe(false)
  })
})
