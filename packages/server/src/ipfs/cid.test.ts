import { describe, expect, it } from 'vitest'
import { base32LowerNoPadding, isContentIdentifier, rawCidFromSha256 } from './cid'

const VERSION_1 = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi'
const VERSION_0 = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG'

describe('isContentIdentifier', () => {
  it('accepts a CIDv1 in base32 and a CIDv0', () => {
    expect(isContentIdentifier(VERSION_1)).toBe(true)
    expect(isContentIdentifier(VERSION_0)).toBe(true)
  })

  it('refuses text that is not a content identifier', () => {
    for (const text of [
      '',
      'not-a-cid',
      VERSION_1.toUpperCase(),
      `${VERSION_1}/extra`,
      VERSION_1.slice(0, 20),
      `${VERSION_0.slice(0, -1)}0`,
      `../${VERSION_1}`,
    ]) {
      expect(isContentIdentifier(text)).toBe(false)
    }
  })
})

describe('rawCidFromSha256', () => {
  it('gives the raw-block identifier of the empty file, which is a known value', () => {
    expect(rawCidFromSha256('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')).toBe(
      'bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku',
    )
  })

  it('refuses a digest that is not 64 lowercase hexadecimal characters', () => {
    expect(() => rawCidFromSha256('E3B0')).toThrow(TypeError)
  })

  it('encodes base32 without padding, including a final partial group', () => {
    expect(base32LowerNoPadding(Buffer.from([0xff]))).toBe('74')
    expect(base32LowerNoPadding(Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00]))).toBe('aaaaaaaa')
  })
})
