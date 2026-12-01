import { describe, expect, it, vi } from 'vitest'
const lookupPublished = vi.hoisted(() => vi.fn(async (_sha256s: readonly string[]) => new Map<string, string>()))
vi.mock('../../ipfs/published-image-cids', () => ({ lookupPublishedImageCids: lookupPublished }))

import { hashBytes } from '../../image-store/hash'
import {
  LOGO_ADDRESS_MODES,
  defaultCidLookup,
  ipfsLogoResolver,
  keepGibLogos,
  parseLogoAddresses,
  publishableDigests,
  type CidLookup,
} from './logo-addresses'

const SHA_A = hashBytes(Buffer.from('a'))
const SHA_B = hashBytes(Buffer.from('b'))
const SHA_SVG = hashBytes(Buffer.from('vector'))
const CID_A = 'bafybeia'
const CID_B = 'bafybeib'

describe('parseLogoAddresses', () => {
  it('reads gib and ipfs, and treats an absent value as gib', () => {
    expect(parseLogoAddresses(undefined)).toBe('gib')
    expect(parseLogoAddresses('gib')).toBe('gib')
    expect(parseLogoAddresses('ipfs')).toBe('ipfs')
  })

  it.each([
    ['an unknown word', 'ftp'],
    ['a different case', 'IPFS'],
    ['an empty value', ''],
    ['a repeated parameter', ['ipfs', 'ipfs']],
    ['a number', 1],
  ])('refuses %s with a 400', (_label, raw) => {
    expect(() => parseLogoAddresses(raw)).toThrow(expect.objectContaining({ status: 400 }))
  })

  it('names the accepted values in the refusal', () => {
    expect(() => parseLogoAddresses('nope')).toThrow(`logoAddresses must be one of: ${LOGO_ADDRESS_MODES.join(', ')}`)
  })
})

describe('publishableDigests', () => {
  it('lists each publishable digest once, sorted, and skips vectors, unstored and non-raster rows', () => {
    const digests = publishableDigests([
      { ext: '.png', contentSha256: SHA_B },
      { ext: '.jpg', contentSha256: SHA_A },
      { ext: '.png', contentSha256: SHA_B },
      { ext: '.svg', contentSha256: SHA_SVG },
      { ext: '.png', contentSha256: null },
      { ext: '.bmp', contentSha256: SHA_A },
      { ext: null, contentSha256: SHA_A },
    ])

    expect(digests).toEqual([SHA_A, SHA_B].sort())
  })
})

describe('ipfsLogoResolver', () => {
  const lookupFrom = (entries: Record<string, string>): CidLookup =>
    vi.fn(
      async (sha256s: readonly string[]) =>
        new Map(sha256s.filter((sha) => sha in entries).map((sha) => [sha, entries[sha]])),
    )

  it('gives ipfs:// for a publishable raster that has a published copy', async () => {
    const resolve = await ipfsLogoResolver([{ ext: '.png', contentSha256: SHA_A }], lookupFrom({ [SHA_A]: CID_A }))

    expect(resolve({ ext: '.png', contentSha256: SHA_A })).toBe(`ipfs://${CID_A}`)
  })

  it('keeps the gib.show address (undefined) for a raster with no published copy', async () => {
    const resolve = await ipfsLogoResolver([{ ext: '.png', contentSha256: SHA_A }], lookupFrom({}))

    expect(resolve({ ext: '.png', contentSha256: SHA_A })).toBeUndefined()
  })

  it('never rewrites a vector, even when the lookup holds a CID for its digest', async () => {
    const resolve = await ipfsLogoResolver([{ ext: '.svg', contentSha256: SHA_SVG }], lookupFrom({ [SHA_SVG]: CID_B }))

    expect(resolve({ ext: '.svg', contentSha256: SHA_SVG })).toBeUndefined()
  })

  it('keeps a row that is a link or has no stored file', async () => {
    const resolve = await ipfsLogoResolver([], lookupFrom({ [SHA_A]: CID_A }))

    expect(resolve({ ext: '.png', contentSha256: null })).toBeUndefined()
    expect(resolve({})).toBeUndefined()
  })

  it('asks the lookup once, for the list digests only', async () => {
    const lookup = lookupFrom({ [SHA_A]: CID_A })
    await ipfsLogoResolver(
      [
        { ext: '.png', contentSha256: SHA_A },
        { ext: '.svg', contentSha256: SHA_B },
      ],
      lookup,
    )

    expect(lookup).toHaveBeenCalledTimes(1)
    expect(lookup).toHaveBeenCalledWith([SHA_A])
  })

  it('does not call the lookup when a list has no publishable digest', async () => {
    const lookup = vi.fn(async () => new Map<string, string>())
    await ipfsLogoResolver([{ ext: '.svg', contentSha256: SHA_B }], lookup)

    expect(lookup).not.toHaveBeenCalled()
  })
})

describe('defaults', () => {
  it('the default lookup answers from the published image table, through the one query', async () => {
    lookupPublished.mockResolvedValueOnce(new Map([[SHA_A, 'cid-a']]))
    const resolve = await ipfsLogoResolver([{ ext: '.png', contentSha256: SHA_A }], defaultCidLookup)

    expect(resolve({ ext: '.png', contentSha256: SHA_A })).toBe('ipfs://cid-a')
    expect(lookupPublished).toHaveBeenCalledWith([SHA_A])
  })

  it('the gib resolver never rewrites a logo', () => {
    expect(keepGibLogos({ ext: '.png', contentSha256: SHA_A })).toBeUndefined()
  })
})
