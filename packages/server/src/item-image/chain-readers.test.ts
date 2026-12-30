import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchPublic: vi.fn(),
  createReader: vi.fn(),
  read: vi.fn(),
}))

vi.mock('../../config', () => ({ default: { valveRpcKey: 'valve-test-key' } }))
vi.mock('../server/url-guard', () => ({ fetchPublic: mocks.fetchPublic }))
vi.mock('./chain-reader', () => ({
  createChainReader: (options: unknown) => {
    mocks.createReader(options)
    return mocks.read
  },
}))

const LIMITS = { timeoutMs: 5000, gasCap: 8_000_000n }
const VALVE_CHAIN_1 = 'https://one.valve.city/rpc/valve-test-key/evm/1'

/** A valve answer for `eth_chainId` on one chain, as its proxy gives it. */
const valveServes = (chainId: number) =>
  new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: `0x${chainId.toString(16)}` }))

/** Loads a fresh copy of the module, so each test starts with an empty valve probe memory. */
const loadChainReaders = async () => {
  vi.resetModules()
  return import('./chain-readers')
}

/** The address list the reader for the last chain was built with. */
const lastHttp = () => {
  const [options] = mocks.createReader.mock.lastCall as [{ chain: { rpcUrls: { default: { http: string[] } } } }]
  return options.chain.rpcUrls.default.http
}

describe('chain readers', () => {
  beforeEach(() => {
    mocks.fetchPublic.mockReset()
    mocks.createReader.mockClear()
  })

  afterEach(() => {
    delete process.env.RPC_1
    delete process.env.RPC_31337
  })

  it('offers a known chain with a public address, and refuses an unknown id or one with only loopback addresses', async () => {
    const { offeredChain } = await loadChainReaders()
    expect(offeredChain(1)?.id).toBe(1)
    expect(offeredChain(4_294_967_295)).toBeUndefined()
    // Hardhat's only default address is loopback, so with no operator address nothing can read it.
    expect(offeredChain(31337)).toBeUndefined()
    process.env.RPC_31337 = 'http://127.0.0.1:8545'
    expect(offeredChain(31337)?.id).toBe(31337)
  })

  it('reads through valve first when valve serves the chain, then the public address', async () => {
    mocks.fetchPublic.mockResolvedValueOnce(valveServes(1))
    const { createChainReaders, offeredChain } = await loadChainReaders()
    await createChainReaders(LIMITS)(offeredChain(1)!)
    expect(lastHttp()[0]).toBe(VALVE_CHAIN_1)
    expect(lastHttp().length).toBeGreaterThan(1)
    expect(mocks.createReader).toHaveBeenLastCalledWith(expect.objectContaining(LIMITS))
  })

  it('leaves valve out when valve does not serve the chain', async () => {
    mocks.fetchPublic.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Unsupported chain' })))
    const { createChainReaders, offeredChain } = await loadChainReaders()
    await createChainReaders(LIMITS)(offeredChain(1)!)
    expect(lastHttp()).not.toContain(VALVE_CHAIN_1)
  })

  it('trusts the operator RPC addresses for this chain', async () => {
    process.env.RPC_1 = 'http://localhost:8549'
    mocks.fetchPublic.mockResolvedValueOnce(valveServes(1))
    const { createChainReaders, offeredChain } = await loadChainReaders()
    await createChainReaders(LIMITS)(offeredChain(1)!)
    expect(mocks.createReader).toHaveBeenLastCalledWith(
      expect.objectContaining({ trustedUrls: ['http://localhost:8549'] }),
    )
    expect(lastHttp()).toContain('http://localhost:8549')
  })

  it('keeps one reader per chain, so a second read builds nothing', async () => {
    mocks.fetchPublic.mockResolvedValueOnce(valveServes(1))
    const { createChainReaders, offeredChain } = await loadChainReaders()
    const readerFor = createChainReaders(LIMITS)
    const chain = offeredChain(1)!
    expect(await readerFor(chain)).toBe(mocks.read)
    expect(await readerFor(chain)).toBe(mocks.read)
    expect(mocks.createReader).toHaveBeenCalledTimes(1)
  })

  it('does not keep a reader built while valve answered transiently, so it is built again', async () => {
    mocks.fetchPublic.mockRejectedValueOnce(new Error('connection reset'))
    const { createChainReaders, offeredChain } = await loadChainReaders()
    const readerFor = createChainReaders(LIMITS)
    const chain = offeredChain(1)!
    await readerFor(chain)
    await readerFor(chain)
    expect(mocks.createReader).toHaveBeenCalledTimes(2)
    expect(lastHttp()).not.toContain(VALVE_CHAIN_1)
  })

  it('shares one valve probe between item pictures and pins', async () => {
    mocks.fetchPublic.mockResolvedValue(valveServes(1))
    const { createChainReaders, offeredChain } = await loadChainReaders()
    const chain = offeredChain(1)!
    await createChainReaders(LIMITS)(chain)
    await createChainReaders({ timeoutMs: 1000, gasCap: 1n })(chain)
    expect(mocks.fetchPublic).toHaveBeenCalledTimes(1)
  })
})
