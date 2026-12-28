import { describe, expect, it } from 'vitest'
import { parseTokenNumber, UINT256_MAX } from './token-number'

describe('parseTokenNumber', () => {
  it('accepts zero and plain decimal numbers', () => {
    expect(parseTokenNumber('0')).toBe(0n)
    expect(parseTokenNumber('42')).toBe(42n)
  })

  it('accepts the largest unsigned 256-bit value and refuses one above it', () => {
    expect(parseTokenNumber(UINT256_MAX.toString())).toBe(UINT256_MAX)
    expect(parseTokenNumber((UINT256_MAX + 1n).toString())).toBeNull()
  })

  it('refuses text that is not an unsigned decimal', () => {
    for (const text of ['', '-1', '01', '0x1f', '1.5', '1e3', ' 7', '7 ', '١٢']) {
      expect(parseTokenNumber(text)).toBeNull()
    }
  })

  it('refuses a number with more digits than the cap, without parsing it', () => {
    expect(parseTokenNumber('9'.repeat(79))).toBeNull()
  })
})
