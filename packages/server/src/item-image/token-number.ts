/**
 * @module item-image/token-number
 * Reads the token number in an item image address. It is an unsigned 256-bit integer, so it is
 * checked here, before any chain call is made with it.
 */

/** The largest unsigned 256-bit integer, which is the largest token number a standard can name. */
export const UINT256_MAX = (1n << 256n) - 1n

/** Plain decimal digits, no sign, no leading zeros. The length cap keeps the test cheap. */
const DECIMAL_TOKEN_NUMBER = /^(0|[1-9]\d{0,77})$/

/**
 * Parse a token number from an address segment.
 *
 * @param text The segment as it arrived in the address.
 * @returns The token number, or null when the text is not an unsigned 256-bit decimal.
 */
export function parseTokenNumber(text: string): bigint | null {
  if (!DECIMAL_TOKEN_NUMBER.test(text)) return null
  const value = BigInt(text)
  return value <= UINT256_MAX ? value : null
}
