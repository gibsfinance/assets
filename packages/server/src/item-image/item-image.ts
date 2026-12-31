/**
 * @module item-image/item-image
 * Answers "what is the picture of token N of this contract". It detects the standard, reads the token
 * address (`tokenURI` or `uri`), finds the picture in the metadata, and returns the sanitized bytes.
 * Answers that the contract or the picture gave are cached, so a repeat asks nothing of the chain.
 * Every step of one answer shares the request's deadline, so the steps together stay within its time.
 */
import { mediaTypeOfBytes, pictureExtensionOfBytes } from '../picture-extension'
import { REMOTE_IMAGE_SHED } from '../server/image/remote-image'
import type { SanitizeAttempt } from '../server/image/sanitizer-pool'
import { type ContractRead, type ContractReadOutcome } from './chain-reader'
import { detectItemStandard, type ItemStandard } from './standards'
import { METADATA_MAX_BYTES, resolveItemImageSource, substituteErc1155Id, TransientFailure } from './item-metadata'
import { parseDataUri } from './data-uri'
import { knownCollectionOf, type KnownCollection } from './known-collections'
import { CONTRACT_URI_ABI, DECIMALS_ABI, ERC1155_URI_ABI, ERC165_ABI, ERC721_TOKEN_URI_ABI, OWNER_OF_ABI } from './abi'
import { reportUnavailable as reportUnavailableToLog } from './unavailable-log'
import { NO_DEADLINE } from './deadline'
import { SOLANA_ITEM_CHAIN_ID } from './solana-item'

/**
 * One item image request, already validated. A null token number asks for the collection's picture
 * (ERC-7572 `contractURI`), which is served when the address has no token logo.
 */
export interface ItemImageRequest {
  chainId: number
  address: `0x${string}`
  tokenNumber: bigint | null
}

/** A picture the service answers with. */
export type ItemPicture = Extract<ItemImageAnswer, { kind: 'image' }>

/** The answer. `unavailable` is a load problem, not a verdict, and is never cached. */
export type ItemImageAnswer =
  { kind: 'image'; mediaType: string; bytes: Buffer } | { kind: 'not-found'; reason: string } | { kind: 'unavailable' }

/** Reads one contract call on one chain. The read ends when `deadline` aborts. */
export type ItemContractReader = (
  chainId: number,
  read: ContractRead,
  options: { deadline: AbortSignal },
) => Promise<ContractReadOutcome>

/**
 * Reads a contract for an EVM item. Solana items never read one, so the service for them is given
 * `NO_CONTRACT_READER`, which answers unavailable if a Solana request ever reaches it.
 */
export const NO_CONTRACT_READER: ItemContractReader = async () => ({ ok: false, reason: 'unavailable' })

/** The services the answer needs. */
export interface ItemImageDependencies {
  readContract: ItemContractReader
  /**
   * The metadata address of a Solana mint, from its Token-2022 extension or its Metaplex record, or null when it
   * names none. Throws `TransientFailure` when the JSON-RPC read fails.
   */
  readSolanaTokenUri: (address: `0x${string}`, options: { deadline: AbortSignal }) => Promise<string | null>
  /** Reads a metadata document's text. The read ends when `deadline` aborts. */
  fetchText: (uri: string, options: { deadline: AbortSignal }) => Promise<string | null>
  /** Sanitized bytes of a remote picture (`sharedRemoteImages.load`). */
  loadRemote: (request: {
    uri: string
    ext: string
    deadline: AbortSignal
  }) => Promise<Buffer | null | typeof REMOTE_IMAGE_SHED>
  /** Sanitizes a picture embedded in the metadata, through the shared sanitizer pool. Says how the attempt ended. */
  sanitizeEmbedded: (bytes: Buffer, ext: string) => Promise<SanitizeAttempt>
  /** Embedded pictures, shared across chains when given. Defaults to a cache of this service's own. */
  embeddedPictures?: AnswerCache<ItemPicture>
  /** Writes the reason an answer is unavailable. The server log by default. */
  reportUnavailable?: (reason: string) => void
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
      // Over a limit means at least one entry is held, so the first key is there.
      while (entries.size > maxEntries || totalBytes > maxBytes) forget(entries.keys().next().value as string)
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
export function createEmbeddedPictureCache(now: () => number): AnswerCache<ItemPicture> {
  return createAnswerCache<ItemPicture>({
    now,
    maxEntries: EMBEDDED_PICTURE_CACHE_MAX_ENTRIES,
    maxBytes: EMBEDDED_PICTURE_CACHE_MAX_BYTES,
    sizeOf: (picture) => picture.bytes.length,
  })
}

/** Thrown when the chain could not be asked, so the caller answers unavailable. */
class ChainUnavailable extends Error {}

/**
 * Build the item image answer. The caches live in the returned function, so one service holds one
 * set of answers.
 *
 * @param dependencies The chain reads, the metadata reader, the picture loader and the sanitizer.
 * @returns A function that answers one request within the deadline it is given.
 */
export function createItemImageService(
  dependencies: ItemImageDependencies,
): (request: ItemImageRequest, deadline?: AbortSignal) => Promise<ItemImageAnswer> {
  const now = dependencies.now ?? (() => Date.now())
  const standards = createAnswerCache<ItemStandard | null>({ now })
  const notFound = createAnswerCache<string>({ now })
  const embeddedPictures = dependencies.embeddedPictures ?? createEmbeddedPictureCache(now)
  const reportUnavailable = dependencies.reportUnavailable ?? reportUnavailableToLog

  /** An unavailable answer, with the reason written to the log so the 503 explains itself. */
  const unavailable = (reason: string): ItemImageAnswer => {
    reportUnavailable(reason)
    return { kind: 'unavailable' }
  }

  const answer = async (request: ItemImageRequest, deadline = NO_DEADLINE): Promise<ItemImageAnswer> => {
    const key = `${request.chainId}:${request.address.toLowerCase()}:${request.tokenNumber ?? 'collection'}`
    const remembered = notFound.get(key)
    if (remembered !== undefined) return { kind: 'not-found', reason: remembered }
    const picture = embeddedPictures.get(key)
    if (picture !== undefined) return picture
    try {
      return await answerUncached(request, key, deadline)
    } catch (error) {
      if (error instanceof ChainUnavailable || error instanceof TransientFailure) return unavailable(error.message)
      throw error
    }
  }

  const rememberNotFound = (key: string, reason: string): ItemImageAnswer => {
    notFound.set(key, reason, NOT_FOUND_TTL_MS)
    return { kind: 'not-found', reason }
  }

  const readOrThrow = async (chainId: number, read: ContractRead, deadline: AbortSignal): Promise<unknown> => {
    const outcome = await dependencies.readContract(chainId, read, { deadline })
    if (outcome.ok) return outcome.value
    if (outcome.reason === 'unavailable') throw new ChainUnavailable('chain read failed')
    return undefined
  }

  const standardOf = async (
    chainId: number,
    address: `0x${string}`,
    deadline: AbortSignal,
  ): Promise<ItemStandard | null> => {
    const key = `${chainId}:${address.toLowerCase()}`
    const cached = standards.get(key)
    if (cached !== undefined) return cached
    const readHere = (read: ContractRead) => readOrThrow(chainId, read, deadline)
    const detected = await detectItemStandard({
      supportsInterface: async (interfaceId) => {
        const value = await readHere({
          address,
          abi: ERC165_ABI,
          functionName: 'supportsInterface',
          args: [interfaceId],
        })
        return value === true
      },
      hasDecimals: async () => {
        const value = await readHere({ address, abi: DECIMALS_ABI, functionName: 'decimals', args: [] })
        return value !== undefined
      },
      hasTokenOneBehaviour: async () => {
        const owner = await readHere({ address, abi: OWNER_OF_ABI, functionName: 'ownerOf', args: [1n] })
        if (owner !== undefined) return true
        const uri = await readHere({ address, abi: ERC721_TOKEN_URI_ABI, functionName: 'tokenURI', args: [1n] })
        return uri !== undefined
      },
    })
    standards.set(key, detected, STANDARD_TTL_MS)
    return detected
  }

  /** The token address. ERC-1155 names it with `uri` and an `{id}` placeholder; the others use `tokenURI`. */
  const tokenUriOf = async (
    request: ItemImageRequest & { tokenNumber: bigint },
    standard: ItemStandard,
    deadline: AbortSignal,
  ): Promise<string | undefined> => {
    const isErc1155 = standard === 'erc1155'
    const value = await readOrThrow(
      request.chainId,
      {
        address: request.address,
        abi: isErc1155 ? ERC1155_URI_ABI : ERC721_TOKEN_URI_ABI,
        functionName: isErc1155 ? 'uri' : 'tokenURI',
        args: [request.tokenNumber],
      },
      deadline,
    )
    if (typeof value !== 'string') return undefined
    return isErc1155 ? substituteErc1155Id(value, request.tokenNumber) : value
  }

  /** The collection picture: the `contractURI` document's image, through the same picture path. */
  const collectionOf = async (
    request: ItemImageRequest,
    key: string,
    deadline: AbortSignal,
  ): Promise<ItemImageAnswer> => {
    const value = await readOrThrow(
      request.chainId,
      { address: request.address, abi: CONTRACT_URI_ABI, functionName: 'contractURI', args: [] },
      deadline,
    )
    if (typeof value !== 'string') return rememberNotFound(key, 'no-collection-picture')
    return pictureOf(value, key, deadline)
  }

  const pictureOf = async (tokenUri: string, key: string, deadline: AbortSignal): Promise<ItemImageAnswer> => {
    const source = await resolveItemImageSource(tokenUri, {
      fetchText: (uri) => dependencies.fetchText(uri, { deadline }),
    })
    if (!source) return rememberNotFound(key, 'no-picture')
    if (source.kind === 'embedded') return sanitizedEmbedded(source.bytes, key)
    // The format is read from the bytes the loader returns, never from the address.
    const loaded = await dependencies.loadRemote({ uri: source.uri, ext: '', deadline })
    if (loaded === REMOTE_IMAGE_SHED) return unavailable('picture shed')
    // A definite refusal (a bad file, an oversized body, a non-success answer) is kept. A timeout or a 429 or
    // 5xx is shed by the loader, so it returns above as unavailable and nothing is kept.
    if (loaded === null) return rememberNotFound(key, 'refused-picture')
    const mediaType = mediaTypeOfBytes(loaded)
    if (mediaType === undefined) return rememberNotFound(key, 'unsupported-picture-type')
    return { kind: 'image', mediaType, bytes: loaded }
  }

  const sanitizedEmbedded = async (bytes: Buffer, key: string): Promise<ItemImageAnswer> => {
    const extension = pictureExtensionOfBytes(bytes)
    if (extension === undefined) return rememberNotFound(key, 'unsupported-picture-type')
    const attempt = await dependencies.sanitizeEmbedded(bytes, extension)
    if (attempt.status === 'sanitized') {
      const mediaType = mediaTypeOfBytes(attempt.bytes)
      if (mediaType === undefined) return rememberNotFound(key, 'unsupported-picture-type')
      const picture: ItemPicture = { kind: 'image', mediaType, bytes: attempt.bytes }
      embeddedPictures.set(key, picture, EMBEDDED_PICTURE_TTL_MS)
      return picture
    }
    if (attempt.status === 'refused' || attempt.status === 'cut-off') return rememberNotFound(key, 'refused-picture')
    return unavailable('sanitizer unavailable')
  }

  /**
   * Why a token has no metadata address. A contract whose `tokenURI` reverts may still hold the token (Moonbirds
   * does): when `ownerOf` names an owner, the token exists and publishes no metadata, which is not "no such token".
   * An ERC-1155 contract cannot say whether a token exists, so its answer stays `no-such-token`.
   */
  const missingTokenUriReason = async (
    request: ItemImageRequest & { tokenNumber: bigint },
    standard: ItemStandard,
    deadline: AbortSignal,
  ): Promise<string> => {
    if (standard !== 'erc721' && standard !== 'erc404') return 'no-such-token'
    const owner = await readOrThrow(
      request.chainId,
      { address: request.address, abi: OWNER_OF_ABI, functionName: 'ownerOf', args: [request.tokenNumber] },
      deadline,
    )
    return typeof owner === 'string' ? 'no-token-metadata' : 'no-such-token'
  }

  /** A Solana item is one mint, so its metadata address comes from the RPC and no contract is read. */
  const solanaItemOf = async (
    request: ItemImageRequest,
    key: string,
    deadline: AbortSignal,
  ): Promise<ItemImageAnswer> => {
    const tokenUri = await dependencies.readSolanaTokenUri(request.address, { deadline })
    if (tokenUri === null) return rememberNotFound(key, 'no-token-metadata')
    return pictureOf(tokenUri, key, deadline)
  }

  /**
   * A token of a collection from before the standards. Its token numbers are checked here, and its picture is the
   * `data:` SVG its own reader gives, which goes through the embedded-picture sanitizer like any other embedded picture.
   */
  const knownCollectionItemOf = async (
    known: KnownCollection,
    item: ItemImageRequest & { tokenNumber: bigint },
    key: string,
    deadline: AbortSignal,
  ): Promise<ItemImageAnswer> => {
    if (!known.hasToken(item.tokenNumber)) return { kind: 'not-found', reason: 'no-such-token' }
    const pictureUri = await known.readPictureUri(item.tokenNumber, (read) => readOrThrow(item.chainId, read, deadline))
    if (pictureUri === undefined) return rememberNotFound(key, 'no-picture')
    const decoded = parseDataUri(pictureUri, { maxBytes: METADATA_MAX_BYTES })
    if (typeof decoded === 'string') return rememberNotFound(key, 'refused-picture')
    return sanitizedEmbedded(decoded.bytes, key)
  }

  const answerUncached = async (
    request: ItemImageRequest,
    key: string,
    deadline: AbortSignal,
  ): Promise<ItemImageAnswer> => {
    if (request.chainId === SOLANA_ITEM_CHAIN_ID) return solanaItemOf(request, key, deadline)
    if (request.tokenNumber === null) return collectionOf(request, key, deadline)
    const item = { ...request, tokenNumber: request.tokenNumber }
    const known = knownCollectionOf(request.chainId, request.address)
    if (known) return knownCollectionItemOf(known, item, key, deadline)
    const standard = await standardOf(request.chainId, request.address, deadline)
    if (!standard) return rememberNotFound(key, 'not-an-item-contract')
    const tokenUri = await tokenUriOf(item, standard, deadline)
    if (tokenUri === undefined) return rememberNotFound(key, await missingTokenUriReason(item, standard, deadline))
    return pictureOf(tokenUri, key, deadline)
  }

  return answer
}
