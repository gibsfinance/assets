import { describe, expect, it, vi } from 'vitest'
import { chooseEnumeration, type EnumerationProbes } from './follow-enumeration'

/** Probes that answer from fixed values, so each rule is reached by its own answers. */
const probes = (overrides: Partial<EnumerationProbes> = {}): EnumerationProbes => ({
  supportsInterface: vi.fn(async () => false),
  totalSupply: vi.fn(async () => 10n),
  hasTokenUri: vi.fn(async () => false),
  ...overrides,
})

describe('chooseEnumeration', () => {
  it('does not prewarm a standard other than ERC-721, and asks nothing of it', async () => {
    const asked = probes()
    expect(await chooseEnumeration('erc1155', asked)).toEqual({
      kind: 'none',
      reason: 'standard erc1155 is not prewarmed',
    })
    expect(asked.totalSupply).not.toHaveBeenCalled()
  })

  it('does not prewarm when totalSupply does not answer', async () => {
    expect(await chooseEnumeration('erc721', probes({ totalSupply: async () => undefined }))).toEqual({
      kind: 'none',
      reason: 'totalSupply() does not answer',
    })
  })

  it('lists by index when the contract is ERC-721 Enumerable', async () => {
    const asked = probes({ supportsInterface: async (id) => id === '0x780e9d63' })
    expect(await chooseEnumeration('erc721', asked)).toEqual({ kind: 'enumerable', total: 10n })
  })

  it('starts at token 0 when tokenURI(0) answers', async () => {
    const asked = probes({ hasTokenUri: async (tokenNumber) => tokenNumber === 0n })
    expect(await chooseEnumeration('erc721', asked)).toEqual({ kind: 'range', first: 0n, total: 10n })
  })

  it('starts at token 1 when only tokenURI(1) answers', async () => {
    const asked = probes({ hasTokenUri: async (tokenNumber) => tokenNumber === 1n })
    expect(await chooseEnumeration('erc721', asked)).toEqual({ kind: 'range', first: 1n, total: 10n })
  })

  it('does not prewarm when neither token 0 nor token 1 has a URI', async () => {
    expect(await chooseEnumeration('erc721', probes())).toEqual({
      kind: 'none',
      reason: 'no enumeration and no token 0 or 1',
    })
  })
})
