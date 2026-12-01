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
