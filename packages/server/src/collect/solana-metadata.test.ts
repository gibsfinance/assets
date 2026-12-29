import { beforeEach, describe, expect, it, vi } from 'vitest'

const { dbMock, utilsMock, failureLog, resolveIssuerImages, rowMock } = vi.hoisted(() => {
  const rowMock = {
    complete: vi.fn(),
    createCounter: vi.fn(),
    incrementTotal: vi.fn(),
    increment: vi.fn(),
  }
  return {
    rowMock,
    failureLog: vi.fn(),
    resolveIssuerImages: vi.fn(),
    dbMock: {
      getKnownChainTokens: vi.fn(),
      insertProvider: vi.fn(),
      insertNetworkFromChainId: vi.fn(),
      insertList: vi.fn(),
      fetchImageAndStoreForToken: vi.fn(),
      getListVersionSnapshot: vi.fn(),
      markListTokensCollected: vi.fn(),
      pruneSupersededListVersions: vi.fn(),
    },
    utilsMock: {
      terminal: {
        get: vi.fn(),
        issue: vi.fn(),
      },
    },
  }
})

vi.mock('../db', () => dbMock)
vi.mock('../utils', () => utilsMock)
vi.mock('@gibs/utils', () => ({
  failureLog,
  limitBy: () => ({ map: async <T, U>(items: T[], fn: (item: T) => Promise<U>) => Promise.all(items.map(fn)) }),
}))
vi.mock('./solana-metadata-image', () => ({ resolveIssuerImages }))
vi.mock('./solana-rpc', () => ({ createSolanaRpc: () => ({ getMultipleAccounts: vi.fn() }) }))

import collector, { collect } from './solana-metadata'

const NETWORK_ID = 'network-solana'
const PROVIDER_ID = 'provider-solana-metadata'
const LIST_ID = 'list-issuer-metadata'
const signal = new AbortController().signal

const knownToken = (providedId: string, name = `Token ${providedId}`) => ({
  providedId,
  name,
  symbol: name.slice(0, 3),
  decimals: 6,
  networkId: NETWORK_ID,
})

beforeEach(() => {
  vi.clearAllMocks()
  utilsMock.terminal.get.mockReturnValue(undefined)
  utilsMock.terminal.issue.mockReturnValue(rowMock)
  dbMock.getKnownChainTokens.mockResolvedValue([])
  dbMock.insertProvider.mockResolvedValue([{ providerId: PROVIDER_ID }])
  dbMock.insertNetworkFromChainId.mockResolvedValue({ networkId: NETWORK_ID })
  dbMock.insertList.mockResolvedValue([{ listId: LIST_ID, license: 'CC0' }])
  dbMock.getListVersionSnapshot.mockResolvedValue({ highest: null, published: null })
  dbMock.fetchImageAndStoreForToken.mockResolvedValue({})
  resolveIssuerImages.mockResolvedValue([])
})

describe('solana-metadata discover', () => {
  it('lists every known token whose issuer names a logo, and nothing else', async () => {
    dbMock.getKnownChainTokens.mockResolvedValue([knownToken('MintA'), knownToken('MintB'), knownToken('MintC')])
    resolveIssuerImages.mockResolvedValue([
      { mint: 'MintA', imageAddress: 'https://issuer.example/a.png' },
      { mint: 'MintC', imageAddress: 'https://issuer.example/c.png' },
    ])

    const manifest = await collector.discover(signal)

    expect(dbMock.getKnownChainTokens).toHaveBeenCalledWith('solana-501', 'solana-metadata')
    expect(resolveIssuerImages).toHaveBeenCalledWith({
      mints: ['MintA', 'MintB', 'MintC'],
      rpc: expect.anything(),
      signal,
    })
    expect(dbMock.insertList).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'issuer-metadata', networkId: NETWORK_ID }),
    )
    expect(manifest).toEqual([
      { providerKey: 'solana-metadata', lists: [{ listKey: 'issuer-metadata', listId: LIST_ID }] },
    ])
    expect(rowMock.complete).toHaveBeenCalled()
  })

  it('writes no list when no known token names a logo', async () => {
    dbMock.getKnownChainTokens.mockResolvedValue([knownToken('MintA')])

    expect(await collector.discover(signal)).toEqual([])
    expect(dbMock.insertList).not.toHaveBeenCalled()
  })

  it('stops after the reads when the run is aborted, before it writes the provider', async () => {
    const aborted = new AbortController()
    aborted.abort()

    expect(await collector.discover(aborted.signal)).toEqual([])
    expect(dbMock.insertProvider).not.toHaveBeenCalled()
  })

  it('reuses the terminal row a previous cycle left behind', async () => {
    utilsMock.terminal.get.mockReturnValue(rowMock)

    await collector.discover(signal)

    expect(utilsMock.terminal.issue).not.toHaveBeenCalled()
  })
})

describe('solana-metadata collect', () => {
  it('stores each logo through the image pipeline, with the list licence, then publishes the list', async () => {
    dbMock.getKnownChainTokens.mockResolvedValue([knownToken('MintA', 'Alpha'), knownToken('MintB', 'Beta')])
    resolveIssuerImages.mockResolvedValue([
      { mint: 'MintA', imageAddress: 'https://issuer.example/a.png' },
      { mint: 'MintB', imageAddress: 'https://issuer.example/b.png' },
    ])
    await collector.discover(signal)

    await collector.collect(signal)

    expect(dbMock.fetchImageAndStoreForToken).toHaveBeenCalledTimes(2)
    expect(dbMock.fetchImageAndStoreForToken).toHaveBeenCalledWith(
      expect.objectContaining({
        listId: LIST_ID,
        listTokenOrderId: 0,
        uri: 'https://issuer.example/a.png',
        originalUri: 'https://issuer.example/a.png',
        providerKey: 'solana-metadata',
        listLicense: 'CC0',
        imageTimeoutMilliseconds: 10_000,
        token: { name: 'Alpha', symbol: 'Alp', decimals: 6, networkId: NETWORK_ID, providedId: 'MintA' },
      }),
    )
    expect(dbMock.markListTokensCollected).toHaveBeenCalledWith(LIST_ID)
    expect(rowMock.increment).toHaveBeenCalledWith('token', 'issuer-metadata:MintB')
  })

  it('logs a logo the pipeline refuses once, counts it as erred, and still publishes the rest', async () => {
    dbMock.getKnownChainTokens.mockResolvedValue([knownToken('MintA'), knownToken('MintB')])
    resolveIssuerImages.mockResolvedValue([
      { mint: 'MintA', imageAddress: 'https://issuer.example/a.svg' },
      { mint: 'MintB', imageAddress: 'https://issuer.example/b.png' },
    ])
    dbMock.fetchImageAndStoreForToken.mockImplementation(async (inputs: { uri: string }) => {
      if (inputs.uri.endsWith('.svg')) throw new Error('rejected')
      return {}
    })
    await collector.discover(signal)

    await collector.collect(signal)

    expect(failureLog).toHaveBeenCalledTimes(1)
    expect(rowMock.increment).toHaveBeenCalledWith('erred', 'issuer-metadata:MintA')
    expect(dbMock.markListTokensCollected).toHaveBeenCalledWith(LIST_ID)
  })

  it('does not publish a list that stored nothing', async () => {
    dbMock.getKnownChainTokens.mockResolvedValue([knownToken('MintA')])
    resolveIssuerImages.mockResolvedValue([{ mint: 'MintA', imageAddress: 'https://issuer.example/a.png' }])
    dbMock.fetchImageAndStoreForToken.mockRejectedValue(new Error('rejected'))
    await collector.discover(signal)

    await collector.collect(signal)

    expect(dbMock.markListTokensCollected).not.toHaveBeenCalled()
  })

  it('stores nothing once the run is aborted', async () => {
    dbMock.getKnownChainTokens.mockResolvedValue([knownToken('MintA')])
    resolveIssuerImages.mockResolvedValue([{ mint: 'MintA', imageAddress: 'https://issuer.example/a.png' }])
    await collector.discover(signal)
    const aborted = new AbortController()
    aborted.abort()

    await collector.collect(aborted.signal)

    expect(dbMock.fetchImageAndStoreForToken).not.toHaveBeenCalled()
  })

  it('does nothing when the last discover() found no list to store', async () => {
    dbMock.getKnownChainTokens.mockResolvedValue([knownToken('MintA')])
    resolveIssuerImages.mockResolvedValue([])
    await collector.discover(signal)

    await collector.collect(signal)

    expect(dbMock.fetchImageAndStoreForToken).not.toHaveBeenCalled()
  })

  it('runs both phases through the standalone export', async () => {
    dbMock.getKnownChainTokens.mockResolvedValue([])

    await collect(signal)

    expect(dbMock.getKnownChainTokens).toHaveBeenCalledTimes(1)
  })
})
