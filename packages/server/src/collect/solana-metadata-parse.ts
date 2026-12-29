/**
 * @module collect/solana-metadata-parse
 *
 * Pure readers for the Solana account bytes the issuer-metadata collector needs: base58, the
 * address of a mint's Metaplex metadata account, the metadata address inside each record, and
 * the address of the logo inside the metadata document. No network and no database, so every
 * rule here is tested with fixed bytes.
 */
import { ed25519 } from '@noble/curves/ed25519'
import { sha256 } from '@noble/hashes/sha2'

/** The Metaplex Token Metadata program. Its metadata accounts are derived from each mint. */
export const METAPLEX_PROGRAM_ID = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s'

/** The key byte that marks a Metaplex record as a metadata account. */
const METAPLEX_METADATA_KEY = 4

/** Where the mint sits in a Metaplex record: after the key byte and the 32-byte update authority. */
const METAPLEX_MINT_OFFSET = 33
const PUBLIC_KEY_LENGTH = 32

/** Where the first length-prefixed string (the name) starts: after the mint. */
const METAPLEX_STRINGS_OFFSET = 65

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

/** The address schemes this collector will fetch: plain web addresses and the IPFS scheme. */
const FETCHABLE_PROTOCOLS = new Set(['http:', 'https:', 'ipfs:'])

/** A value read from an JSON-RPC account record: `null` when the account does not exist. */
export type RawAccount = { data: unknown } | null

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/**
 * Decode base58 text to bytes. Leading `1` characters become leading zero bytes.
 *
 * @param text - The base58 text.
 * @returns The bytes, or `null` when the text holds a character outside the alphabet.
 */
export const decodeBase58 = (text: string): Uint8Array | null => {
  let value = 0n
  for (const character of text) {
    const digit = BASE58_ALPHABET.indexOf(character)
    if (digit === -1) return null
    value = value * 58n + BigInt(digit)
  }
  const bytes: number[] = []
  while (value > 0n) {
    bytes.unshift(Number(value % 256n))
    value /= 256n
  }
  for (const character of text) {
    if (character !== '1') break
    bytes.unshift(0)
  }
  return Uint8Array.from(bytes)
}

/**
 * Encode bytes as base58 text. Leading zero bytes become leading `1` characters.
 *
 * @param bytes - The bytes.
 * @returns The base58 text.
 */
export const encodeBase58 = (bytes: Uint8Array): string => {
  let value = 0n
  for (const byte of bytes) value = value * 256n + BigInt(byte)
  let text = ''
  while (value > 0n) {
    text = BASE58_ALPHABET.charAt(Number(value % 58n)) + text
    value /= 58n
  }
  let leadingZeros = 0
  for (const byte of bytes) {
    if (byte !== 0) break
    leadingZeros += 1
  }
  return '1'.repeat(leadingZeros) + text
}

const textBytes = (text: string): Uint8Array => new TextEncoder().encode(text)

const concatenate = (parts: Uint8Array[]): Uint8Array => {
  const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    joined.set(part, offset)
    offset += part.length
  }
  return joined
}

const equalBytes = (left: Uint8Array, right: Uint8Array): boolean =>
  left.length === right.length && left.every((byte, index) => byte === right[index])

/** A program-derived address is off the ed25519 curve. A point on the curve is not one. */
const isOnCurve = (candidate: Uint8Array): boolean => {
  try {
    ed25519.ExtendedPoint.fromHex(candidate)
    return true
  } catch {
    return false
  }
}

/**
 * The address of a mint's Metaplex metadata account: the program-derived address for the seeds
 * `"metadata"`, the program id and the mint. The bump counts down from 255 to the first value
 * that lands off the curve, which is the same search the on-chain program runs.
 *
 * @param mint - The mint, base58.
 * @returns The metadata account's address, base58, or `null` when the mint is not 32 bytes of base58.
 */
export const metaplexMetadataAddress = (mint: string): string | null => {
  const mintBytes = decodeBase58(mint)
  if (mintBytes?.length !== PUBLIC_KEY_LENGTH) return null
  // The program id is a constant that decodes, so the decode needs no guard of its own.
  const programBytes = decodeBase58(METAPLEX_PROGRAM_ID) as Uint8Array
  const candidateFor = (bump: number): Uint8Array =>
    sha256(
      concatenate([
        textBytes('metadata'),
        programBytes,
        mintBytes,
        Uint8Array.of(bump),
        programBytes,
        textBytes('ProgramDerivedAddress'),
      ]),
    )
  let bump = 255
  while (isOnCurve(candidateFor(bump))) bump -= 1
  return encodeBase58(candidateFor(bump))
}

/**
 * The metadata address of a Token-2022 mint, read from its `tokenMetadata` extension as the RPC's
 * `jsonParsed` encoding returns it.
 *
 * @param account - The mint account from `getMultipleAccounts` with `jsonParsed`.
 * @returns The extension's `uri` (empty when the extension holds none), or `null` when the mint has no
 *   such extension.
 */
export const token2022MetadataUri = (account: RawAccount | undefined): string | null => {
  if (!account || !isRecord(account.data)) return null
  const parsed = account.data.parsed
  if (!isRecord(parsed) || !isRecord(parsed.info) || !Array.isArray(parsed.info.extensions)) return null
  const metadata = parsed.info.extensions.find(
    (extension: unknown) => isRecord(extension) && extension.extension === 'tokenMetadata',
  )
  if (!isRecord(metadata) || !isRecord(metadata.state)) return null
  return typeof metadata.state.uri === 'string' ? metadata.state.uri : null
}

/** One length-prefixed string of a Metaplex record, and the offset just after it. */
type ReadString = { text: string; next: number }

/**
 * Read a little-endian length-prefixed UTF-8 string, dropping the zero bytes the program pads it with.
 *
 * @returns The string and the offset after it, or `null` when the record is too short for it.
 */
const readString = (bytes: Uint8Array, offset: number): ReadString | null => {
  if (offset + 4 > bytes.length) return null
  const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, true)
  const end = offset + 4 + length
  if (end > bytes.length) return null
  const text = new TextDecoder().decode(bytes.subarray(offset + 4, end)).replace(/\0+$/, '')
  return { text, next: end }
}

/**
 * The `uri` of a Metaplex metadata record. The record is: a key byte, the update authority, the
 * mint, then the name, symbol and uri as length-prefixed strings.
 *
 * @param record - The record's bytes.
 * @param mint - The mint the record must name. A record for another mint is refused.
 * @returns The uri (empty when the record holds none), or `null` for a record that is not a
 *   metadata account for this mint.
 */
export const metaplexMetadataUri = (record: Uint8Array, mint: string): string | null => {
  const mintBytes = decodeBase58(mint)
  if (record[0] !== METAPLEX_METADATA_KEY || !mintBytes) return null
  const recordMint = record.subarray(METAPLEX_MINT_OFFSET, METAPLEX_MINT_OFFSET + PUBLIC_KEY_LENGTH)
  if (!equalBytes(recordMint, mintBytes)) return null
  const name = readString(record, METAPLEX_STRINGS_OFFSET)
  const symbol = name && readString(record, name.next)
  const uri = symbol && readString(record, symbol.next)
  return uri ? uri.text : null
}

/**
 * Accept an address only when it is a non-empty http, https or ipfs address.
 *
 * @param value - The address as read from a list, a chain record or a metadata document.
 * @returns The trimmed address, or `null` when it is not a fetchable address.
 */
export const fetchableAddress = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  try {
    return FETCHABLE_PROTOCOLS.has(new URL(trimmed).protocol) ? trimmed : null
  } catch {
    return null
  }
}

/**
 * The logo address inside a token's metadata document (its `image` field).
 *
 * @param document - The parsed JSON of the metadata address.
 * @returns The logo address, or `null` when the document names none.
 */
export const imageAddressFromMetadata = (document: unknown): string | null =>
  isRecord(document) ? fetchableAddress(document.image) : null
