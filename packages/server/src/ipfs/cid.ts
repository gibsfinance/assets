/**
 * @module ipfs/cid
 * Recognises the shape of an IPFS content identifier, before anything looks it up.
 *
 * Only the shape is checked here. Whether a CID was published is a question for the database.
 * Two shapes are accepted: CIDv1 in base32 (the form Pinata returns with `cidVersion: 1`, which
 * starts with `b`), and CIDv0 (base58, starts with `Qm`).
 */

/** CIDv1 in base32 lowercase: a `b` prefix, then the bytes in base32. */
const CID_VERSION_1_PATTERN = /^b[a-z2-7]{58,}$/
/** CIDv0: a base58 sha256 multihash, always 46 characters starting `Qm`. */
const CID_VERSION_0_PATTERN = /^Qm[1-9A-HJ-NP-Za-km-z]{44}$/

/**
 * Whether the text has the shape of an IPFS content identifier.
 *
 * @param text The text from a request path.
 * @returns True for a well-formed CIDv1 (base32) or CIDv0.
 */
export function isContentIdentifier(text: string): boolean {
  return CID_VERSION_1_PATTERN.test(text) || CID_VERSION_0_PATTERN.test(text)
}

/** The multicodec for a raw block, and the multihash code and length for sha2-256. */
const RAW_CODEC = 0x55
const SHA2_256_CODE = 0x12
const SHA2_256_LENGTH = 0x20
/** Lowercase RFC 4648 base32, the alphabet multibase `b` names. */
const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/

/**
 * Encodes bytes as unpadded lowercase base32.
 *
 * @param bytes The bytes to encode.
 * @returns The base32 text, without the multibase prefix.
 */
export function base32LowerNoPadding(bytes: Uint8Array): string {
  let pendingBits = 0
  let accumulator = 0
  let text = ''
  for (const byte of bytes) {
    accumulator = ((accumulator << 8) | byte) & 0xffff
    pendingBits += 8
    while (pendingBits >= 5) {
      pendingBits -= 5
      text += BASE32_ALPHABET[(accumulator >> pendingBits) & 31]
    }
  }
  if (pendingBits > 0) text += BASE32_ALPHABET[(accumulator << (5 - pendingBits)) & 31]
  return text
}

/**
 * The CIDv1 that a single raw block of these bytes has: raw codec, sha2-256 multihash of the digest,
 * base32 with the `b` prefix. A file of at most 256 KiB is one block, so Pinata's answer for it must
 * equal this value. Anything else means the file was pinned wrapped in another object.
 *
 * @param sha256Hex The lowercase hexadecimal sha256 of the file's bytes.
 * @returns The content identifier, such as `bafkrei...`.
 * @throws TypeError when the digest is not 64 lowercase hexadecimal characters.
 */
export function rawCidFromSha256(sha256Hex: string): string {
  if (!SHA256_HEX_PATTERN.test(sha256Hex)) throw new TypeError('expected a lowercase sha256 hexadecimal digest')
  const digest = Buffer.from(sha256Hex, 'hex')
  const multihash = Buffer.concat([Buffer.from([1, RAW_CODEC, SHA2_256_CODE, SHA2_256_LENGTH]), digest])
  return `b${base32LowerNoPadding(multihash)}`
}
