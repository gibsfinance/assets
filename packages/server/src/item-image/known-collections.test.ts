import { describe, expect, it, vi } from 'vitest'
import { PUNK_IMAGE_SVG_ABI } from './abi'
import type { KnownCollection } from './known-collections'
import { knownCollectionOf } from './known-collections'

const PUNKS = '0xb47e3cd837ddf8e4c57f05d70ab865de6e193bbb'

/** CryptoPunks, failing the test if the table has lost it. */
const cryptoPunks = (): KnownCollection => {
  const known = knownCollectionOf(1, PUNKS)
  if (!known) throw new Error('CryptoPunks is not in the table')
  return known
}

describe('knownCollectionOf', () => {
  it('finds CryptoPunks on Ethereum whatever the case of the address', () => {
    expect(knownCollectionOf(1, '0xB47E3cd837dDF8E4c57F05d70Ab865de6e193BBB')?.standard).toBe('erc721')
  })

  it('finds nothing for the same address on another chain', () => {
    expect(knownCollectionOf(137, PUNKS)).toBeUndefined()
  })

  it('finds nothing for another address on Ethereum', () => {
    expect(knownCollectionOf(1, '0x0000000000000000000000000000000000000001')).toBeUndefined()
  })
})

describe('CryptoPunks reader', () => {
  it('has tokens 0 to 9999 and no others', () => {
    const { hasToken } = cryptoPunks()
    expect([0n, 9999n].map(hasToken)).toEqual([true, true])
    expect([-1n, 10000n].map(hasToken)).toEqual([false, false])
  })

  it('reads the picture from the data contract with punkImageSvg', async () => {
    const read = vi.fn(async () => 'data:image/svg+xml;utf8,<svg></svg>')
    expect(await cryptoPunks().readPictureUri(7n, read)).toBe('data:image/svg+xml;utf8,<svg></svg>')
    expect(read).toHaveBeenCalledWith({
      address: '0x16f5a35647d6f03d5d3da7b35409d65ba03af3b2',
      abi: PUNK_IMAGE_SVG_ABI,
      functionName: 'punkImageSvg',
      args: [7n],
      gasLimit: 30_000_000n,
    })
  })

  it('answers no picture when the read gives something that is not text', async () => {
    expect(await cryptoPunks().readPictureUri(7n, async () => undefined)).toBeUndefined()
  })
})
