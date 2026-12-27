import { ed25519 } from '@noble/curves/ed25519'
import { sha256 } from '@noble/hashes/sha2'
import { describe, expect, it } from 'vitest'
import {
  METAPLEX_PROGRAM_ID,
  decodeBase58,
  encodeBase58,
  fetchableAddress,
  imageAddressFromMetadata,
  metaplexMetadataAddress,
  metaplexMetadataUri,
  token2022MetadataUri,
} from './solana-metadata-parse'

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'

/** A length-prefixed little-endian string, as a Metaplex record stores it. */
const lengthPrefixed = (text: string): number[] => {
  const bytes = [...new TextEncoder().encode(text)]
  return [bytes.length, 0, 0, 0, ...bytes]
}

/** A Metaplex metadata record for `mint` whose uri is `uri`, padded with the zero bytes the program adds. */
const metaplexRecord = (mint: string, uri: string): Uint8Array =>
  Uint8Array.from([
    4,
    ...new Uint8Array(32).fill(7),
    ...decodeBase58(mint)!,
    ...lengthPrefixed('Name'),
    ...lengthPrefixed('SYM'),
    ...lengthPrefixed(`${uri}\0\0`),
  ])

describe('base58', () => {
  it('decodes single characters and keeps leading ones as zero bytes', () => {
    expect([...decodeBase58('2')!]).toEqual([1])
    expect([...decodeBase58('112')!]).toEqual([0, 0, 1])
  })

  it('refuses a character outside the alphabet', () => {
    expect(decodeBase58('0OIl')).toBeNull()
  })

  it('encodes bytes back to the same text', () => {
    expect(encodeBase58(Uint8Array.from([0, 0, 1]))).toBe('112')
    expect(encodeBase58(decodeBase58(USDC)!)).toBe(USDC)
  })
})

describe('metaplexMetadataAddress', () => {
  it('derives a 32-byte address for a mint, and the same one every time', () => {
    const address = metaplexMetadataAddress(USDC)
    expect(address).not.toBeNull()
    expect(decodeBase58(address!)?.length).toBe(32)
    expect(metaplexMetadataAddress(USDC)).toBe(address)
  })

  it('moves to a lower bump when the first candidate lies on the curve', () => {
    // The first candidate (bump 255) is on the curve for about half of all mints, so a search of 256
    // mints finds one. The derived address must then be off the curve and differ from that candidate.
    const program = decodeBase58(METAPLEX_PROGRAM_ID)!
    const candidateAtBump255 = (mintBytes: Uint8Array): Uint8Array =>
      sha256(
        Uint8Array.from([
          ...new TextEncoder().encode('metadata'),
          ...program,
          ...mintBytes,
          255,
          ...program,
          ...new TextEncoder().encode('ProgramDerivedAddress'),
        ]),
      )
    const onCurve = (bytes: Uint8Array): boolean => {
      try {
        ed25519.ExtendedPoint.fromHex(bytes)
        return true
      } catch {
        return false
      }
    }
    const mint = Array.from({ length: 256 }, (_, index) =>
      encodeBase58(Uint8Array.from({ length: 32 }, (_unused, byte) => (byte === 31 ? index : 1))),
    ).find((candidate) => onCurve(candidateAtBump255(decodeBase58(candidate)!)))
    expect(mint).toBeDefined()

    const address = metaplexMetadataAddress(mint!)

    expect(address).not.toBeNull()
    expect(onCurve(decodeBase58(address!)!)).toBe(false)
    expect(address).not.toBe(encodeBase58(candidateAtBump255(decodeBase58(mint!)!)))
  })

  it('refuses a mint that is not 32 bytes of base58', () => {
    expect(metaplexMetadataAddress('short')).toBeNull()
    expect(metaplexMetadataAddress('0OIl0OIl')).toBeNull()
  })
})

describe('token2022MetadataUri', () => {
  const mintWith = (extensions: unknown) => ({ data: { parsed: { info: { extensions } } } })

  it('reads the uri of the tokenMetadata extension', () => {
    const account = mintWith([
      { extension: 'transferFeeConfig', state: {} },
      { extension: 'tokenMetadata', state: { uri: 'https://example.com/a.json' } },
    ])
    expect(token2022MetadataUri(account)).toBe('https://example.com/a.json')
  })

  it('returns an empty uri as empty', () => {
    expect(token2022MetadataUri(mintWith([{ extension: 'tokenMetadata', state: { uri: '' } }]))).toBe('')
  })

  it('returns null when the account is missing or not parsed', () => {
    expect(token2022MetadataUri(null)).toBeNull()
    expect(token2022MetadataUri(undefined)).toBeNull()
    expect(token2022MetadataUri({ data: ['AAAA', 'base64'] })).toBeNull()
    expect(token2022MetadataUri({ data: { parsed: {} } })).toBeNull()
  })

  it('returns null when there is no extension list, no metadata extension, or no state', () => {
    expect(token2022MetadataUri(mintWith('none'))).toBeNull()
    expect(token2022MetadataUri(mintWith([{ extension: 'other', state: {} }]))).toBeNull()
    expect(token2022MetadataUri(mintWith([{ extension: 'tokenMetadata' }]))).toBeNull()
  })

  it('returns null when the uri is not text', () => {
    expect(token2022MetadataUri(mintWith([{ extension: 'tokenMetadata', state: { uri: 5 } }]))).toBeNull()
  })
})

describe('metaplexMetadataUri', () => {
  const mint = USDC

  it('reads the uri and drops the padding zero bytes', () => {
    expect(metaplexMetadataUri(metaplexRecord(mint, 'https://example.com/m.json'), mint)).toBe(
      'https://example.com/m.json',
    )
  })

  it('returns an empty uri as empty', () => {
    expect(metaplexMetadataUri(metaplexRecord(mint, ''), mint)).toBe('')
  })

  it('refuses a record that is not a metadata account', () => {
    const record = metaplexRecord(mint, 'https://example.com/m.json')
    record[0] = 5
    expect(metaplexMetadataUri(record, mint)).toBeNull()
  })

  it('refuses a record for another mint, and a mint that is not base58', () => {
    const record = metaplexRecord(mint, 'https://example.com/m.json')
    expect(metaplexMetadataUri(record, 'So11111111111111111111111111111111111111112')).toBeNull()
    expect(metaplexMetadataUri(record, '0OIl')).toBeNull()
  })

  it('refuses a record that stops before its name, symbol or uri', () => {
    const record = metaplexRecord(mint, 'https://example.com/m.json')
    expect(metaplexMetadataUri(record.subarray(0, 65), mint)).toBeNull()
    expect(metaplexMetadataUri(record.subarray(0, 65 + 4 + 4), mint)).toBeNull()
    expect(metaplexMetadataUri(record.subarray(0, 65 + 4 + 4 + 4 + 3 + 4), mint)).toBeNull()
  })
})

describe('fetchableAddress', () => {
  it('accepts http, https and ipfs addresses, trimmed', () => {
    expect(fetchableAddress(' https://example.com/a.png ')).toBe('https://example.com/a.png')
    expect(fetchableAddress('http://example.com/a.png')).toBe('http://example.com/a.png')
    expect(fetchableAddress('ipfs://QmExample/a.png')).toBe('ipfs://QmExample/a.png')
  })

  it('refuses empty, relative, non-text and other-scheme addresses', () => {
    expect(fetchableAddress('')).toBeNull()
    expect(fetchableAddress('/relative/a.png')).toBeNull()
    expect(fetchableAddress('javascript:alert(1)')).toBeNull()
    expect(fetchableAddress(42)).toBeNull()
  })
})

describe('imageAddressFromMetadata', () => {
  it('reads the image field of a metadata document', () => {
    expect(imageAddressFromMetadata({ image: 'https://example.com/logo.png' })).toBe('https://example.com/logo.png')
  })

  it('returns null for a document with no usable image, or no document', () => {
    expect(imageAddressFromMetadata({ image: '' })).toBeNull()
    expect(imageAddressFromMetadata({})).toBeNull()
    expect(imageAddressFromMetadata(['https://example.com/logo.png'])).toBeNull()
    expect(imageAddressFromMetadata(null)).toBeNull()
  })
})
