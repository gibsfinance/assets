/**
 * @module item-image/item-image
 * Answers "what is the picture of token N of this contract". It detects the standard, reads the token
 * address (`tokenURI` or `uri`), finds the picture in the metadata, and returns the sanitized bytes.
 * Answers that the contract or the picture gave are cached, so a repeat asks nothing of the chain.
 */
import { REMOTE_IMAGE_SHED } from '../server/image/remote-image'
import type { SanitizeAttempt } from '../server/image/sanitizer-pool'
import { type ContractRead, type ContractReadOutcome } from './chain-reader'
import { detectItemStandard, type ItemStandard } from './standards'
import { resolveItemImageSource, substituteErc1155Id, TransientFailure } from './item-metadata'
import { ERC1155_URI_ABI, ERC165_ABI, ERC721_TOKEN_URI_ABI } from './abi'

/** One item image request, already validated. */
export interface ItemImageRequest {
  chainId: number
  address: `0x${string}`
  tokenNumber: bigint
}

/** The answer. `unavailable` is a load problem, not a verdict, and is never cached. */
export type ItemImageAnswer =
  { kind: 'image'; mediaType: string; bytes: Buffer } | { kind: 'not-found'; reason: string } | { kind: 'unavailable' }

/** Reads one contract call on one chain. */
export type ItemContractReader = (chainId: number, read: ContractRead) => Promise<ContractReadOutcome>

/** The services the answer needs. */
export interface ItemImageDependencies {
  readContract: ItemContractReader
  fetchText: (uri: string) => Promise<string | null>
  /** Sanitized bytes of a remote picture (`sharedRemoteImages.load`). */
  loadRemote: (request: { uri: string; ext: string }) => Promise<Buffer | null | typeof REMOTE_IMAGE_SHED>
  /** Sanitizes a picture embedded in the metadata, through the shared sanitizer pool. Says how the attempt ended. */
  sanitizeEmbedded: (bytes: Buffer, ext: string) => Promise<SanitizeAttempt>
  /** Embedded pictures, shared across chains when given. Defaults to a cache of this service's own. */
  embeddedPictures?: AnswerCache<ItemImageAnswer>
  now?: () => number
}

/** How long a standard detection is kept. */
export const STANDARD_TTL_MS = 60 * 60 * 1000
/** How long a "not found" answer is kept. Short, because a token can be minted later. */
export const NOT_FOUND_TTL_MS = 10 * 60 * 1000
/** How long a picture embedded in metadata is kept after it was sanitized. Short, because the token can change. */
export const EMBEDDED_PICTURE_TTL_MS = 60 * 1000
/** Most cached answers held at once. The oldest goes first. */
export const CACHE_MAX_ENTRIES = 10_000

const MEDIA_TYPE_BY_EXTENSION = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
} as const

/** The picture extensions the service serves. */
export type PictureExtension = keyof typeof MEDIA_TYPE_BY_EXTENSION

const EXTENSION_BY_MEDIA_TYPE: Readonly<Record<string, string>> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'image/avif': '.avif',
}

/** The picture formats the sanitizer can read, by the extension a link names. */
export const mediaTypeOfExtension = (extension: PictureExtension): string => MEDIA_TYPE_BY_EXTENSION[extension]

/** The extension the sanitizer is given for a picture's media type, when it is a supported format. */
export const extensionOfMediaType = (mediaType: string): string | undefined => EXTENSION_BY_MEDIA_TYPE[mediaType]

/** The picture extension named by an address's path, or undefined. */
export function extensionOfAddress(address: string): PictureExtension | undefined {
  const match = /\.(png|jpe?g|gif|webp|svg|avif)(?=[?#]|$)/i.exec(address)
  if (!match) return undefined
  const extension = `.${match[1].toLowerCase()}`
  // The pattern admits only the supported extensions, so this names one of the keys above.
  return (extension === '.jpeg' ? '.jpg' : extension) as PictureExtension
}

/** A small map that forgets its oldest entry once full, and an entry after its time. */
export interface AnswerCache<Value> {
  get: (key: string) => Value | undefined
  set: (key: string, value: Value, ttlMs: number) => void
}

/** Limits and clock for `createAnswerCache`. */
export interface AnswerCacheOptions<Value> {
  now: () => number
  /** Most entries kept. */
  maxEntries?: number
  /** Most bytes kept, as `sizeOf` counts them. */
  maxBytes?: number
  /** Bytes one value takes. Zero when the cache is not bounded by size. */
  sizeOf?: (value: Value) => number
}

/**
 * Build a bounded cache whose entries expire. On each write it drops expired entries, then the oldest
 * entries while it is over either limit.
 *
 * @param options.now The clock.
 * @param options.maxEntries The most entries kept.
 * @param options.maxBytes The most bytes kept.
 * @param options.sizeOf The bytes one value takes.
 * @returns The cache.
 */
export function createAnswerCache<Value>({
  now,
  maxEntries = CACHE_MAX_ENTRIES,
  maxBytes = Number.POSITIVE_INFINITY,
  sizeOf = () => 0,
}: AnswerCacheOptions<Value>): AnswerCache<Value> {
  const entries = new Map<string, { value: Value; expiresAt: number; size: number }>()
  let totalBytes = 0
  const forget = (key: string): void => {
    const entry = entries.get(key)
    if (!entry) return
    totalBytes -= entry.size
    entries.delete(key)
  }
  const dropExpired = (): void => {
    const time = now()
    for (const [key, entry] of entries) if (entry.expiresAt <= time) forget(key)
  }
  return {
    get(key) {
      const entry = entries.get(key)
      if (!entry) return undefined
      if (entry.expiresAt <= now()) {
        forget(key)
        return undefined
      }
      return entry.value
    },
    set(key, value, ttlMs) {
      forget(key)
      dropExpired()
      const size = sizeOf(value)
      entries.set(key, { value, expiresAt: now() + ttlMs, size })
      totalBytes += size
      while (entries.size > maxEntries || totalBytes > maxBytes) {
        const oldest = entries.keys().next()
        if (oldest.done) return
        forget(oldest.value)
      }
    },
  }
}

/** Most embedded pictures held across every chain. */
export const EMBEDDED_PICTURE_CACHE_MAX_ENTRIES = 200
/** Most bytes of embedded pictures held across every chain. */
export const EMBEDDED_PICTURE_CACHE_MAX_BYTES = 32 * 1024 * 1024

/**
 * The cache of sanitized embedded pictures. One instance is shared by every chain: its keys carry the
 * chain id, and one set of limits bounds the memory in total.
 *
 * @param now The clock.
 * @returns The cache.
 */
export function createEmbeddedPictureCache(now: () => number): AnswerCache<ItemImageAnswer> {
  return createAnswerCache<ItemImageAnswer>({
    now,
    maxEntries: EMBEDDED_PICTURE_CACHE_MAX_ENTRIES,
    maxBytes: EMBEDDED_PICTURE_CACHE_MAX_BYTES,
    sizeOf: (picture) => (picture.kind === 'image' ? picture.bytes.length : 0),
  })
}

/** Thrown when the chain could not be asked, so the caller answers unavailable. */
class ChainUnavailable extends Error {}

/**
 * Build the item image answer. The caches live in the returned function, so one service holds one
 * set of answers.
 *
 * @param dependencies The chain reads, the metadata reader, the picture loader and the sanitizer.
 * @returns A function that answers one request.
 */
export function createItemImageService(
  dependencies: ItemImageDependencies,
): (request: ItemImageRequest) => Promise<ItemImageAnswer> {
  const now = dependencies.now ?? (() => Date.now())
  const standards = createAnswerCache<ItemStandard | null>({ now })
  const notFound = createAnswerCache<string>({ now })
  const embeddedPictures = dependencies.embeddedPictures ?? createEmbeddedPictureCache(now)

  const answer = async (request: ItemImageRequest): Promise<ItemImageAnswer> => {
    const key = `${request.chainId}:${request.address.toLowerCase()}:${request.tokenNumber}`
    const remembered = notFound.get(key)
    if (remembered !== undefined) return { kind: 'not-found', reason: remembered }
    const picture = embeddedPictures.get(key)
    if (picture !== undefined) return picture
    try {
      return await answerUncached(request, key)
    } catch (error) {
      if (error instanceof ChainUnavailable || error instanceof TransientFailure) return { kind: 'unavailable' }
      throw error
    }
  }

  const rememberNotFound = (key: string, reason: string): ItemImageAnswer => {
    notFound.set(key, reason, NOT_FOUND_TTL_MS)
    return { kind: 'not-found', reason }
  }

  const readOrThrow = async (chainId: number, read: ContractRead): Promise<unknown> => {
    const outcome = await dependencies.readContract(chainId, read)
    if (outcome.ok) return outcome.value
    if (outcome.reason === 'unavailable') throw new ChainUnavailable('chain read failed')
    return undefined
  }

  const standardOf = async (chainId: number, address: `0x${string}`): Promise<ItemStandard | null> => {
    const key = `${chainId}:${address.toLowerCase()}`
    const cached = standards.get(key)
    if (cached !== undefined) return cached
    const detected = await detectItemStandard(async (interfaceId) => {
      const value = await readOrThrow(chainId, {
        address,
        abi: ERC165_ABI,
        functionName: 'supportsInterface',
        args: [interfaceId],
      })
      return value === true
    })
    standards.set(key, detected, STANDARD_TTL_MS)
    return detected
  }

  const tokenUriOf = async (request: ItemImageRequest, standard: ItemStandard): Promise<string | undefined> => {
    const isErc721 = standard === 'erc721'
    const value = await readOrThrow(request.chainId, {
      address: request.address,
      abi: isErc721 ? ERC721_TOKEN_URI_ABI : ERC1155_URI_ABI,
      functionName: isErc721 ? 'tokenURI' : 'uri',
      args: [request.tokenNumber],
    })
    if (typeof value !== 'string') return undefined
    return isErc721 ? value : substituteErc1155Id(value, request.tokenNumber)
  }

  const pictureOf = async (tokenUri: string, key: string): Promise<ItemImageAnswer> => {
    const source = await resolveItemImageSource(tokenUri, { fetchText: dependencies.fetchText })
    if (!source) return rememberNotFound(key, 'no-picture')
    if (source.kind === 'embedded') {
      const extension = extensionOfMediaType(source.mediaType)
      if (!extension) return rememberNotFound(key, 'unsupported-picture-type')
      return sanitizedEmbedded(source.bytes, extension, source.mediaType, key)
    }
    const extension = extensionOfAddress(source.uri)
    if (!extension) return rememberNotFound(key, 'unsupported-picture-type')
    const loaded = await dependencies.loadRemote({ uri: source.uri, ext: extension })
    if (loaded === REMOTE_IMAGE_SHED) return { kind: 'unavailable' }
    // The loader does not say whether a download timed out or the file was refused, so this answer is not kept
    // here; the loader keeps its own short memory of the address.
    if (loaded === null) return { kind: 'not-found', reason: 'refused-picture' }
    return { kind: 'image', mediaType: mediaTypeOfExtension(extension), bytes: loaded }
  }

  const sanitizedEmbedded = async (
    bytes: Buffer,
    extension: string,
    mediaType: string,
    key: string,
  ): Promise<ItemImageAnswer> => {
    const attempt = await dependencies.sanitizeEmbedded(bytes, extension)
    if (attempt.status === 'sanitized') {
      const picture: ItemImageAnswer = { kind: 'image', mediaType, bytes: attempt.bytes }
      embeddedPictures.set(key, picture, EMBEDDED_PICTURE_TTL_MS)
      return picture
    }
    if (attempt.status === 'refused' || attempt.status === 'cut-off') return rememberNotFound(key, 'refused-picture')
    return { kind: 'unavailable' }
  }

  const answerUncached = async (request: ItemImageRequest, key: string): Promise<ItemImageAnswer> => {
    const standard = await standardOf(request.chainId, request.address)
    if (!standard) return rememberNotFound(key, 'not-an-item-contract')
    const tokenUri = await tokenUriOf(request, standard)
    if (tokenUri === undefined) return rememberNotFound(key, 'no-such-token')
    return pictureOf(tokenUri, key)
  }

  return answer
}
