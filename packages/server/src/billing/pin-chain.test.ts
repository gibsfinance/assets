import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ContractReadOutcome } from '../item-image/chain-reader'
import {
  ChainUnavailable,
  detectContractStandard,
  detectPinStandard,
  readContractName,
  readerForChain,
} from './pin-chain'

const { reader, createReader } = vi.hoisted(() => ({ reader: vi.fn(), createReader: vi.fn() }))
vi.mock('../item-image/chain-reader', () => ({
  createChainReader: (options: unknown) => {
    createReader(options)
    return reader
  },
}))
// No valve key, so the shared valve check never probes the network in these tests.
vi.mock('../../config', () => ({ default: { valveRpcKey: undefined } }))

const ADDRESS = '0x00000000000000000000000000000000000000c3' as const
const ERC721_ID = '0x80ac58cd'
const ERC165_ID = '0x01ffc9a7'

/** A reader that answers `supportsInterface` for the listed ids and `decimals` as given. */
const answering = (supported: string[], decimals: 'ok' | 'reverted' = 'reverted') =>
  vi.fn(
    async ({
      functionName,
      args,
    }: {
      functionName: string
      args: readonly unknown[]
    }): Promise<ContractReadOutcome> => {
      if (functionName === 'supportsInterface')
        return { ok: true, value: args[0] === ERC165_ID || supported.includes(args[0] as string) }
      return decimals === 'ok' ? { ok: true, value: 18 } : { ok: false, reason: 'reverted' }
    },
  )

describe('detectContractStandard', () => {
  it('finds ERC-721 through its interface id', async () => {
    const read = answering([ERC721_ID])
    expect(await detectContractStandard(read, ADDRESS)).toBe('erc721')
  })

  it('finds ERC-404 when there is no ERC-165 and decimals answers', async () => {
    const read = vi.fn(async ({ functionName }: { functionName: string }): Promise<ContractReadOutcome> =>
      functionName === 'supportsInterface' ? { ok: false, reason: 'reverted' as const } : { ok: true, value: 18 },
    )
    expect(await detectContractStandard(read, ADDRESS)).toBe('erc404')
  })

  it('finds ERC-404 through token one tokenURI when ownerOf does not answer', async () => {
    const read = vi.fn(async ({ functionName }: { functionName: string }): Promise<ContractReadOutcome> => {
      if (functionName === 'decimals') return { ok: true, value: 18 }
      if (functionName === 'tokenURI') return { ok: true, value: 'ipfs://token' }
      return { ok: false, reason: 'reverted' }
    })
    expect(await detectContractStandard(read, ADDRESS)).toBe('erc404')
  })

  it('treats a chain that cannot answer as unavailable, not as no standard', async () => {
    const read = vi.fn(async (): Promise<ContractReadOutcome> => ({ ok: false, reason: 'unavailable' }))
    await expect(detectContractStandard(read, ADDRESS)).rejects.toBeInstanceOf(ChainUnavailable)
  })

  it('finds no standard for a plain contract', async () => {
    expect(await detectContractStandard(answering([]), ADDRESS)).toBeNull()
  })
})

describe('detectPinStandard', () => {
  it('refuses a chain id that is not configured, before any read', async () => {
    reader.mockClear()
    await expect(detectPinStandard(4_294_967_295, ADDRESS)).rejects.toBeInstanceOf(ChainUnavailable)
    expect(reader).not.toHaveBeenCalled()
  })

  it('reads through the item-image reader for a configured chain, and keeps that reader', async () => {
    reader.mockImplementation(answering([ERC721_ID]))
    expect(await detectPinStandard(1, ADDRESS)).toBe('erc721')
    expect(await detectPinStandard(1, ADDRESS)).toBe('erc721')
    expect(reader).toHaveBeenCalled()
  })
})

describe('readerForChain', () => {
  afterEach(() => {
    delete process.env.RPC_84532
  })

  it('reads a chain outside the old seven-chain list, such as Arbitrum', async () => {
    reader.mockImplementation(answering([ERC721_ID]))
    expect(await detectPinStandard(42161, ADDRESS)).toBe('erc721')
    expect(createReader).toHaveBeenLastCalledWith(
      expect.objectContaining({ chain: expect.objectContaining({ id: 42161 }) }),
    )
  })

  it('trusts an operator RPC address on loopback, the same as item pictures do', async () => {
    process.env.RPC_84532 = 'http://localhost:8549'
    await readerForChain(84532)
    expect(createReader).toHaveBeenLastCalledWith(expect.objectContaining({ trustedUrls: ['http://localhost:8549'] }))
  })

  it('refuses a chain that no address can read, before any read', async () => {
    reader.mockClear()
    await expect(readerForChain(31337)).rejects.toBeInstanceOf(ChainUnavailable)
    expect(reader).not.toHaveBeenCalled()
  })
})

describe('readContractName', () => {
  it('returns the name the contract gives, read with name()', async () => {
    reader.mockResolvedValueOnce({ ok: true, value: 'Test Collection' })
    expect(await readContractName(1, ADDRESS)).toBe('Test Collection')
    expect(reader).toHaveBeenLastCalledWith(expect.objectContaining({ functionName: 'name', args: [] }))
  })

  it('returns null when the contract reverts or answers something that is not text', async () => {
    reader.mockResolvedValueOnce({ ok: false, reason: 'reverted' })
    expect(await readContractName(1, ADDRESS)).toBeNull()
    reader.mockResolvedValueOnce({ ok: true, value: 7 })
    expect(await readContractName(1, ADDRESS)).toBeNull()
  })

  it('throws ChainUnavailable when the chain cannot answer', async () => {
    reader.mockResolvedValueOnce({ ok: false, reason: 'unavailable' })
    await expect(readContractName(1, ADDRESS)).rejects.toBeInstanceOf(ChainUnavailable)
  })

  it('throws ChainUnavailable for a chain that is not configured', async () => {
    await expect(readContractName(4_294_967_295, ADDRESS)).rejects.toBeInstanceOf(ChainUnavailable)
  })
})

describe('cleanContractName through readContractName', () => {
  it('trims the name and keeps at most 128 characters', async () => {
    reader.mockResolvedValueOnce({ ok: true, value: `  ${'n'.repeat(200)}  ` })
    expect(await readContractName(1, ADDRESS)).toBe('n'.repeat(128))
  })

  it('answers null for a name that is empty once trimmed', async () => {
    reader.mockResolvedValueOnce({ ok: true, value: '   ' })
    expect(await readContractName(1, ADDRESS)).toBeNull()
  })
})

describe('detectPinStandard for known and pre-standard contracts', () => {
  it('prices CryptoPunks as ERC-721 without a chain read', async () => {
    reader.mockClear()
    expect(await detectPinStandard(1, '0xb47e3cd837ddf8e4c57f05d70ab865de6e193bbb')).toBe('erc721')
    expect(reader).not.toHaveBeenCalled()
  })

  it('finds ERC-721 for a contract with no item interface whose token one answers', async () => {
    const read = vi.fn(async ({ functionName }: { functionName: string }): Promise<ContractReadOutcome> =>
      functionName === 'tokenURI'
        ? { ok: true, value: 'https://app.example/metadata/1' }
        : { ok: false, reason: 'reverted' },
    )
    reader.mockImplementation(read)
    expect(await detectPinStandard(137, ADDRESS)).toBe('erc721')
  })
})
