import { describe, expect, it, vi } from 'vitest'
import type { ContractReadOutcome } from '../item-image/chain-reader'
import { ChainUnavailable, detectContractStandard, detectPinStandard, findChain, readContractName } from './pin-chain'

const { reader } = vi.hoisted(() => ({ reader: vi.fn() }))
vi.mock('../item-image/chain-reader', () => ({ createChainReader: () => reader }))
// The real chain list loads the command-line parser and terminal view; the lookup needs only one chain.
vi.mock('../chains', () => ({ default: () => ({ mainnet: { id: 1, rpcUrls: { default: { http: [] } } } }) }))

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
    await expect(detectPinStandard(999_999_999, ADDRESS)).rejects.toBeInstanceOf(ChainUnavailable)
    expect(reader).not.toHaveBeenCalled()
  })

  it('reads through the item-image reader for a configured chain, and keeps that reader', async () => {
    reader.mockImplementation(answering([ERC721_ID]))
    expect(await detectPinStandard(1, ADDRESS)).toBe('erc721')
    expect(await detectPinStandard(1, ADDRESS)).toBe('erc721')
    expect(reader).toHaveBeenCalled()
  })
})

describe('findChain', () => {
  it('finds a configured chain and answers undefined for an unknown id', async () => {
    expect((await findChain(1))?.id).toBe(1)
    expect(await findChain(999_999_999)).toBeUndefined()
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
    await expect(readContractName(2, ADDRESS)).rejects.toBeInstanceOf(ChainUnavailable)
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
