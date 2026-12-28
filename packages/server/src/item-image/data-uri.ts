/**
 * @module item-image/data-uri
 * Reads a `data:` address (RFC 2397) that a contract or a metadata document carries. Fully on-chain
 * images, such as Uniswap's position art, live in these. The address is parsed here; nothing in it is
 * fetched.
 */

/** A decoded `data:` address. */
export interface DataUri {
  /** The media type named in the address, lowercase, without parameters. */
  mediaType: string
  bytes: Buffer
}

/** Why a `data:` address was not read. */
export type DataUriRefusal = 'malformed' | 'too-large'

/**
 * Characters a percent-encoded payload can take before its decoded size is known. Each decoded byte
 * costs at most four text characters (a UTF-8 code point), so this bounds the text before decoding.
 */
const TEXT_PER_BYTE = 4

/**
 * Decode a `data:` address.
 *
 * @param uri The whole address, starting with `data:`.
 * @param options.maxBytes The largest decoded payload accepted.
 * @returns The decoded address, or the reason it was refused.
 */
export function parseDataUri(uri: string, { maxBytes }: { maxBytes: number }): DataUri | DataUriRefusal {
  if (uri.length > maxBytes * TEXT_PER_BYTE + 64) return 'too-large'
  const separator = uri.indexOf(',')
  if (!uri.startsWith('data:') || separator < 0) return 'malformed'
  const header = uri.slice('data:'.length, separator)
  const isBase64 = header.endsWith(';base64')
  const mediaType = (isBase64 ? header.slice(0, -';base64'.length) : header).split(';')[0].trim().toLowerCase()
  const payload = uri.slice(separator + 1)
  const bytes = isBase64 ? decodeBase64(payload) : decodePercent(payload)
  if (!bytes) return 'malformed'
  if (bytes.length > maxBytes) return 'too-large'
  return { mediaType: mediaType || 'text/plain', bytes }
}

/** Base64 text as bytes. Null when the text is not well formed. */
function decodeBase64(payload: string): Buffer | null {
  const compact = payload.replace(/\s/g, '')
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 === 1) return null
  return Buffer.from(compact, 'base64')
}

/** Percent-encoded text as bytes. A `%` that is not followed by two hex digits is kept as written. */
function decodePercent(payload: string): Buffer {
  const pieces = payload.split(/(%[0-9a-fA-F]{2})/)
  return Buffer.concat(
    pieces.map((piece) =>
      /^%[0-9a-fA-F]{2}$/.test(piece) ? Buffer.from([parseInt(piece.slice(1), 16)]) : Buffer.from(piece, 'utf8'),
    ),
  )
}
