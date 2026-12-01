import { describe, expect, it } from 'vitest'
import { isContentIdentifier } from './cid'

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
