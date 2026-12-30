/**
 * @module item-image/item-metadata
 * Turns a contract's token address into the item's picture. The address is the output of `tokenURI`
 * (ERC-721) or `uri` (ERC-1155). A `data:` address is decoded in place. Any other address is a
 * metadata document, read through the project fetch with a size cap.
 */
import { fetch as projectFetch } from '../fetch'
import { readCapped } from '../read-capped'
import { isTransientStatus } from '../server/image/remote-image'
import { type DataUri, parseDataUri } from './data-uri'
import { NO_DEADLINE } from './deadline'

/** Largest metadata document read, in bytes. */
export const METADATA_MAX_BYTES = 256 * 1024

/** Time one metadata download may take, in milliseconds. */
export const METADATA_TIMEOUT_MS = 5000

/** Where an item's picture comes from: bytes already in the metadata, or an address to fetch. */
export type ItemImageSource = { kind: 'embedded'; mediaType: string; bytes: Buffer } | { kind: 'remote'; uri: string }

/**
 * Replace the `{id}` placeholder of an ERC-1155 URI. The EIP writes the id as 64 lowercase
 * hexadecimal characters with no `0x` and leading zeros.
 *
 * @param uri The URI the contract returned.
 * @param tokenNumber The token number.
 * @returns The URI with the id in place.
 */
export function substituteErc1155Id(uri: string, tokenNumber: bigint): string {
  return uri.replaceAll('{id}', tokenNumber.toString(16).padStart(64, '0'))
}

/** A download that failed for a reason that may pass: a timeout, a connection error, or a busy or broken host. */
export class TransientFailure extends Error {}

/**
 * Read a metadata document's text, with a size cap and a time limit. It goes through the project
 * fetch, which applies the private-address guard and the IPFS gateway rewrite.
 *
 * @param uri The address the contract named.
 * @param options.fetchImpl The fetch to use. The project fetch by default.
 * @param options.deadline The request's deadline. The download gets the time left of it, up to `METADATA_TIMEOUT_MS`.
 * @returns The text, or null when the document is a definite answer (missing, not a success, or over the cap).
 * @throws {TransientFailure} When the download timed out, failed to connect, or was answered with 429 or a 5xx.
 */
export async function fetchMetadataText(
  uri: string,
  {
    fetchImpl = projectFetch as typeof fetch,
    deadline = NO_DEADLINE,
  }: { fetchImpl?: typeof fetch; deadline?: AbortSignal } = {},
): Promise<string | null> {
  const signal = AbortSignal.any([AbortSignal.timeout(METADATA_TIMEOUT_MS), deadline])
  const response = await fetchImpl(uri, { signal }).catch(() => {
    throw new TransientFailure('metadata request failed')
  })
  if (!response.ok) {
    if (isTransientStatus(response.status)) throw new TransientFailure(`metadata answered ${response.status}`)
    return null
  }
  const bytes = await readCapped(response, METADATA_MAX_BYTES).catch(() => {
    throw new TransientFailure('metadata body failed')
  })
  return bytes ? bytes.toString('utf8') : null
}

/**
 * Read the picture out of a token address. It handles a `data:` document, a metadata document with
 * `image` or `image_data`, and an address that is itself an image (`animation_url` is used only when
 * it names an image file).
 *
 * @param tokenUri The address the contract returned.
 * @param options.fetchText Reads a metadata document's text.
 * @returns Where the picture comes from, or null when the address holds none.
 */
export async function resolveItemImageSource(
  tokenUri: string,
  { fetchText }: { fetchText: (uri: string) => Promise<string | null> },
): Promise<ItemImageSource | null> {
  if (tokenUri.startsWith('data:')) return fromDataDocument(tokenUri)
  const text = await fetchText(tokenUri)
  if (text === null) return null
  return fromMetadataText(text)
}

/** The picture named by a `data:` token address, which is a metadata document in its own right. */
function fromDataDocument(tokenUri: string): ItemImageSource | null {
  const document = parseDataUri(tokenUri, { maxBytes: METADATA_MAX_BYTES })
  if (typeof document === 'string') return null
  return fromMetadataText(document.bytes.toString('utf8'))
}

/**
 * The picture named by a metadata document. `image` wins, then the raw SVG in `image_data`, then an
 * `animation_url` that names an image file.
 */
function fromMetadataText(text: string): ItemImageSource | null {
  const document = parseJsonObject(text)
  if (!document) return null
  if (typeof document.image === 'string' && document.image) return sourceFromAddress(document.image)
  if (typeof document.image_data === 'string' && document.image_data) return sourceFromAddress(document.image_data)
  if (typeof document.animation_url === 'string' && isImageAddress(document.animation_url)) {
    return sourceFromAddress(document.animation_url)
  }
  return null
}

/** A JSON object from text, or null when the text is not one. */
function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text)
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** A picture address: a `data:` address, raw SVG markup, or an address to fetch. */
function sourceFromAddress(address: string): ItemImageSource | null {
  if (address.startsWith('data:')) {
    const decoded = parseDataUri(address, { maxBytes: METADATA_MAX_BYTES })
    return typeof decoded === 'string' ? null : embedded(decoded)
  }
  if (address.trimStart().startsWith('<')) {
    return embedded({ mediaType: 'image/svg+xml', bytes: Buffer.from(address, 'utf8') })
  }
  return isHttpLike(address) ? { kind: 'remote', uri: address } : null
}

/** Whether an address is one the project fetch reads. */
function isHttpLike(address: string): boolean {
  return /^(https?|ipfs):\/\//i.test(address)
}

/** Whether an address names an image file by its extension. */
function isImageAddress(address: string): boolean {
  return /\.(png|jpe?g|gif|webp|svg|avif)(\?|#|$)/i.test(address)
}

/** The embedded source for decoded bytes. */
function embedded({ mediaType, bytes }: DataUri): ItemImageSource {
  return { kind: 'embedded', mediaType, bytes }
}
