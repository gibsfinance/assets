import { describe, expect, it, vi } from 'vitest'
import { ContractFunctionRevertedError, encodeErrorResult, RpcRequestError, type Chain } from 'viem'
import { readContract } from 'viem/actions'
import { createChainReader } from './chain-reader'

const chainWith = (http: string[]): Chain =>
  ({
    id: 1,
    name: 'test',
    nativeCurrency: { name: 'E', symbol: 'E', decimals: 18 },
    rpcUrls: { default: { http } },
  }) as unknown as Chain

const request = { address: '0x0000000000000000000000000000000000000001' as const, abi: [], functionName: 'f', args: [] }

describe('createChainReader', () => {
  it('returns the value and passes the gas cap to the call', async () => {
    const read = vi.fn(async (_client: unknown, _request: unknown) => 'value')
    const reader = createChainReader({
      chain: chainWith(['https://rpc.example/key']),
      timeoutMs: 10,
      gasCap: 5n,
      read: read as unknown as typeof readContract,
    })
    expect(await reader(request)).toEqual({ ok: true, value: 'value' })
    expect(read.mock.calls[0]?.[1]).toMatchObject({ gas: 5n, functionName: 'f' })
  })

  it('reports an EVM execution failure the node returns as an RPC error as reverted, not unavailable', async () => {
    // CryptoPunks has no ERC-165: a call to its fallback hits an invalid opcode.
    const read = async () => {
      throw new RpcRequestError({
        body: { method: 'eth_call' },
        url: 'https://rpc.example',
        error: { code: -32003, message: 'EVM error: InvalidFEOpcode' },
      })
    }
    const reader = createChainReader({ chain: chainWith(['https://rpc.example']), timeoutMs: 10, gasCap: 5n, read })
    expect(await reader(request)).toEqual({ ok: false, reason: 'reverted' })
  })

  it('makes no call once the deadline has passed', async () => {
    let calls = 0
    const read = async () => {
      calls += 1
      return 1n
    }
    const reader = createChainReader({
      chain: chainWith(['https://rpc.example']),
      timeoutMs: 10,
      gasCap: 5n,
      read: read as unknown as typeof readContract,
    })
    expect(await reader(request, { deadline: AbortSignal.abort() })).toEqual({ ok: false, reason: 'unavailable' })
    expect(calls).toBe(0)
  })

  it('still reports an ordinary RPC failure as unavailable', async () => {
    const read = async () => {
      throw new RpcRequestError({
        body: { method: 'eth_call' },
        url: 'https://rpc.example',
        error: { code: -32005, message: 'rate limit exceeded' },
      })
    }
    const reader = createChainReader({ chain: chainWith(['https://rpc.example']), timeoutMs: 10, gasCap: 5n, read })
    expect(await reader(request)).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('reports a revert as reverted', async () => {
    const read = async () => {
      throw new ContractFunctionRevertedError({ abi: [], functionName: 'f' })
    }
    const reader = createChainReader({ chain: chainWith(['https://rpc.example']), timeoutMs: 10, gasCap: 5n, read })
    expect(await reader(request)).toEqual({ ok: false, reason: 'reverted' })
  })

  it('reports any other failure as unavailable and does not keep the RPC address in its outcome', async () => {
    const read = async () => {
      throw new Error('request to https://rpc.example/secret-key failed')
    }
    const reader = createChainReader({
      chain: chainWith(['https://rpc.example/secret-key']),
      timeoutMs: 10,
      gasCap: 5n,
      read,
    })
    const outcome = await reader(request)
    expect(outcome).toEqual({ ok: false, reason: 'unavailable' })
    expect(JSON.stringify(outcome)).not.toContain('secret-key')
  })

  it('reports unavailable without any RPC address configured', async () => {
    const reader = createChainReader({ chain: chainWith([]), timeoutMs: 10, gasCap: 5n })
    expect(await reader(request)).toEqual({ ok: false, reason: 'unavailable' })
  })
})

describe('createChainReader with an OffchainLookup revert (ERC-3668)', () => {
  const offchainLookupAbi = [
    {
      type: 'error',
      name: 'OffchainLookup',
      inputs: [
        { name: 'sender', type: 'address' },
        { name: 'urls', type: 'string[]' },
        { name: 'callData', type: 'bytes' },
        { name: 'callbackFunction', type: 'bytes4' },
        { name: 'extraData', type: 'bytes' },
      ],
    },
  ] as const
  const revertData = encodeErrorResult({
    abi: offchainLookupAbi,
    errorName: 'OffchainLookup',
    args: ['0x0000000000000000000000000000000000000001', ['https://internal.example/ccip'], '0x', '0x00000000', '0x'],
  })

  it('makes no request to the URLs the contract names, and reports the revert', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({ jsonrpc: '2.0', id: 1, error: { code: 3, message: 'execution reverted', data: revertData } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    try {
      const reader = createChainReader({
        chain: chainWith(['https://rpc.example/key']),
        timeoutMs: 1000,
        gasCap: 5n,
        read: readContract,
      })
      const abi = [
        { type: 'function', name: 'f', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
      ] as const
      const outcome = await reader({ ...request, abi, functionName: 'f' })
      const urls = fetchMock.mock.calls.map((call) => call[0])
      expect(urls).not.toContain('https://internal.example/ccip')
      expect(urls.every((url) => url === 'https://rpc.example/key')).toBe(true)
      expect(outcome).toEqual({ ok: false, reason: 'reverted' })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('createChainReader public addresses', () => {
  it('refuses a configured public address that is on loopback, and reaches a trusted one', async () => {
    const { createServer } = await import('node:http')
    const hits = { count: 0 }
    const server = createServer((_request, response) => {
      hits.count += 1
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1' }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const { port } = server.address() as { port: number }
    const url = `http://127.0.0.1:${port}`
    const ping = async (client: unknown) =>
      (client as { request: (r: unknown) => Promise<unknown> }).request({ method: 'eth_chainId' })
    try {
      const refused = createChainReader({ chain: chainWith([url]), timeoutMs: 1000, gasCap: 5n, read: ping as never })
      expect(await refused(request)).toEqual({ ok: false, reason: 'unavailable' })
      expect(hits.count).toBe(0)
      const trusted = createChainReader({
        chain: chainWith([url]),
        timeoutMs: 1000,
        gasCap: 5n,
        trustedUrls: [url],
        read: ping as never,
      })
      expect(await trusted(request)).toEqual({ ok: true, value: '0x1' })
      expect(hits.count).toBe(1)
    } finally {
      server.close()
    }
  })

  it('carries no key from an error that names a valve address', async () => {
    const key = 'valve-test-key-91c2'
    const read = vi.fn(async () => {
      throw new Error(`HTTP request failed. URL: https://one.valve.city/rpc/${key}/evm/1`)
    })
    const reader = createChainReader({
      chain: chainWith([`https://one.valve.city/rpc/${key}/evm/1`]),
      timeoutMs: 10,
      gasCap: 5n,
      read: read as unknown as typeof readContract,
    })
    const outcome = await reader(request)
    expect(outcome).toEqual({ ok: false, reason: 'unavailable' })
    expect(JSON.stringify(outcome)).not.toContain(key)
  })
})

describe('createChainReader per-request gas limit', () => {
  it('uses the request gas limit instead of the cap, and does not forward the field to the call', async () => {
    const read = vi.fn(async (_client: unknown, _request: unknown) => 'value')
    const reader = createChainReader({
      chain: chainWith(['https://rpc.example/key']),
      timeoutMs: 10,
      gasCap: 5n,
      read: read as unknown as typeof readContract,
    })
    await reader({ ...request, gasLimit: 30n })
    const sent = read.mock.calls[0]?.[1] as Record<string, unknown>
    expect(sent).toMatchObject({ gas: 30n, functionName: 'f' })
    expect(sent).not.toHaveProperty('gasLimit')
  })

  it('keeps the cap when a request gives no gas limit', async () => {
    const read = vi.fn(async (_client: unknown, _request: unknown) => 'value')
    const reader = createChainReader({
      chain: chainWith(['https://rpc.example/key']),
      timeoutMs: 10,
      gasCap: 5n,
      read: read as unknown as typeof readContract,
    })
    await reader(request)
    expect(read.mock.calls[0]?.[1]).toMatchObject({ gas: 5n })
  })
})
