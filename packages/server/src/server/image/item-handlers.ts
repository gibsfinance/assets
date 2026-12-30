/**
 * @module server/image/item-handlers
 * `GET /image/:chainId/:address/:tokenNumber`: the picture of one item (an ERC-721 or ERC-1155 token).
 * The address and token number are checked before any chain call. A chain read, a metadata download
 * and a picture load each have a limit, and every answer that is not a picture is kept for a while.
 */
import type { Request, RequestHandler, Response } from 'express'
import type { Chain } from 'viem'
import config from '../../../config'
import { createConcurrencyGate, GATE_FULL } from './concurrency-gate'
import { createRateLimiter } from './rate-limit'
import { clientAddressOf } from './client-address'
import { setImageSecurityHeaders } from './headers'
import { createRemoteImageLoader, REMOTE_IMAGE_MAX_BYTES, sharedSanitizer } from './remote-image'
import { sanitizeWithPlace } from './sanitizer-pool'
import { refuse } from './refusal'
import { attributionHeaders } from './attribution'
import { fetch as projectFetch } from '../../fetch'
import { fetchPublic } from '../url-guard'
import { createChainReader, type ContractReader } from '../../item-image/chain-reader'
import {
  createEmbeddedPictureCache,
  createItemImageService,
  type ItemImageAnswer,
  type ItemImageRequest,
} from '../../item-image/item-image'
import { fetchMetadataText, TransientFailure } from '../../item-image/item-metadata'
import { NO_CONTRACT_READER } from '../../item-image/item-image'
import { solanaItemAddress, solanaMintOfAddress, SOLANA_ITEM_CHAIN_ID } from '../../item-image/solana-item'
import { metadataAddressesByMint } from '../../collect/solana-metadata-image'
import { createSolanaRpc } from '../../collect/solana-rpc'
import { readSolanaMetadataSettings } from '../../collect/solana-metadata-settings'
import { failureLog } from '@gibs/utils'
import { itemStore, type StoredPicture } from '../../item-image/item-store'
import { parseTokenNumber } from '../../item-image/token-number'
import {
  chainEndpoints,
  isOfferedChain,
  createLeastRecentlyUsedCache,
  createValveServedCheck,
  ITEM_READER_CACHE_SIZE,
  itemChainList,
  overrideEndpoints,
  viemChainById,
} from '../../item-image/item-chain'

/** Time one chain call may take, per RPC address, in milliseconds. */
export const ITEM_CHAIN_TIMEOUT_MS = 5000

/** Most gas one item read may use. It bounds a contract that computes its token URI on chain. */
export const ITEM_READ_GAS_CAP = 8_000_000n

/** Item images drawn at once. More wait in line; past the line, 503. */
export const ITEM_CONCURRENCY = 4

/**
 * Time one item request may take, in milliseconds, from its arrival. Every step (the chain reads, the metadata
 * download, the picture load) gets only the time left of it, and it includes the wait in the gate.
 */
export const ITEM_REQUEST_DEADLINE_MS = 8000

/**
 * Places one caller may hold in the item gate, running or waiting: under half of its 36 places (4 running, a line of
 * 32), so one caller cannot take them all. Enough for a page that shows a gallery of a collection's items; at 2, the
 * third picture on any such page was refused.
 */
export const ITEM_PLACES_PER_CALLER = 16

/** Item pictures one caller may fetch at once. Its other places wait, so another caller always finds a free slot. */
export const ITEM_RUNNING_PER_CALLER = 2

/** Item image requests a minute for one item, and for all items. */
const ITEM_PER_IMAGE_LIMIT = 30
/** Item image requests a minute for one caller, and for all callers. */
const ITEM_PER_CALLER_LIMIT = 120
const ITEM_GLOBAL_LIMIT = 600

/** A chain segment: a plain chain id, or the `eip155-` form the other image routes take. */
const CHAIN_SEGMENT = /^(?:eip155-)?(\d+)$/
const ADDRESS = /^0x[0-9a-fA-F]{40}$/

const itemLimiter = createRateLimiter({ perImageLimit: ITEM_PER_IMAGE_LIMIT, globalLimit: ITEM_GLOBAL_LIMIT })
const callerLimiter = createRateLimiter({ perImageLimit: ITEM_PER_CALLER_LIMIT, globalLimit: ITEM_GLOBAL_LIMIT })
const gate = createConcurrencyGate({
  limit: ITEM_CONCURRENCY,
  maxPerKey: ITEM_PLACES_PER_CALLER,
  maxActivePerKey: ITEM_RUNNING_PER_CALLER,
})

/**
 * Largest item picture downloaded, in bytes. Link-mode token logos keep the shared 512 KB cap. A picture can
 * be far larger (Azuki #1 is 637 KB), so items get 8 MB. The memory bound is the sanitizer place limit: at most
 * `REMOTE_IMAGE_PLACES` files are held at once, so at most 8 x 8 MB = 64 MB of downloaded bytes wait at any time.
 * Decoding stays bounded by `MAX_INPUT_PIXELS`. Only rasters get this cap: vectors are capped at 512 KB, see
 * `itemRemoteImages`.
 */
export const ITEM_PICTURE_MAX_BYTES = 8 * 1024 * 1024

/**
 * Remote pictures of items. It has its own loader, because it fetches through the project fetch, which reads
 * `ipfs://` addresses through the gateways. The shared loader's fetch does not, so those pictures never loaded.
 * Timeouts and 429 or 5xx answers are shed, not charged, so only a definite refusal is remembered.
 */
const itemRemoteImages = createRemoteImageLoader({
  sanitizer: sharedSanitizer,
  fetchImpl: projectFetch as typeof fetch,
  maxBytes: ITEM_PICTURE_MAX_BYTES,
  // A vector can hold the one sanitizer worker for its whole budget, so vectors keep the shared 512 KB cap.
  vectorMaxBytes: REMOTE_IMAGE_MAX_BYTES,
  shedTransientFailures: true,
})

/** Readers, one per chain, built on first use. The least recently used is dropped, so a caller cannot grow the count. */
const readers = createLeastRecentlyUsedCache<number, ContractReader>(ITEM_READER_CACHE_SIZE)

/**
 * The chain with this id when viem knows it and it has an address to read through (see `isOfferedChain`). Answers
 * from the chain list alone, so a chain nobody can read is refused without any chain call.
 *
 * @param chainId The chain id.
 * @returns The chain, or undefined when it is not offered.
 */
function offeredChain(chainId: number): Chain | undefined {
  const chain = viemChainById(chainId)
  return chain && isOfferedChain(chain, overrideEndpoints(chainId, process.env)) ? chain : undefined
}

/**
 * Whether valve's proxy serves a chain. The probe goes through the outbound guard, never the project fetch, which
 * records a failed answer with its full address, and the valve address carries the key.
 */
const valveServedCheck = createValveServedCheck({
  valveKey: config.valveRpcKey,
  fetchImpl: fetchPublic as typeof fetch,
  now: Date.now,
})

/**
 * The reader for an offered chain. It reads through valve's proxy when the proxy serves the chain, then the chain's
 * `RPC_<id>` addresses, then viem's public address. A reader built while valve's answer was transient is not kept,
 * so the next answer after its time-to-live builds it again.
 *
 * @param chain The offered chain (see `offeredChain`).
 * @returns The reader.
 */
async function readerFor(chain: Chain): Promise<ContractReader> {
  const existing = readers.get(chain.id)
  if (existing) return existing
  const overrides = overrideEndpoints(chain.id, process.env)
  const valveAnswer = await valveServedCheck(chain.id)
  const http = chainEndpoints({
    chain,
    valveKey: config.valveRpcKey,
    valveServes: valveAnswer === 'served',
    overrides,
  })
  const reader = createChainReader({
    chain: { ...chain, rpcUrls: { ...chain.rpcUrls, default: { ...chain.rpcUrls.default, http } } },
    timeoutMs: ITEM_CHAIN_TIMEOUT_MS,
    gasCap: ITEM_READ_GAS_CAP,
    trustedUrls: overrides,
  })
  if (valveAnswer !== 'transient') readers.set(chain.id, reader)
  return reader
}

/** Sanitized embedded pictures, one cache for every chain, so the memory limit is not multiplied by the chain count. */
const sharedEmbeddedPictures = createEmbeddedPictureCache(() => Date.now())

/** The item image services, one per chain, built on first use from that chain's reader. Each keeps its caches. */
const answerers = createLeastRecentlyUsedCache<number, ItemAnswerer>(ITEM_READER_CACHE_SIZE)

/**
 * The item image service for a chain. The reader is the chain's own, so the service needs no lookup of its own.
 *
 * @param chainId The chain id.
 * @param reader The chain's reader.
 * @returns The service that answers requests on that chain.
 */
function answererFor(chainId: number, reader: ContractReader): ItemAnswerer {
  const existing = answerers.get(chainId)
  if (existing) return existing
  const answer = createItemImageService({
    readContract: (_chainId, read, options) => reader(read, options),
    readSolanaTokenUri: solanaTokenUriOf,
    ...sharedPictureDependencies,
  })
  answerers.set(chainId, answer)
  return answer
}

/** The picture services shared by every chain: the metadata reader, the remote loader and the sanitizer. */
const sharedPictureDependencies = {
  fetchText: (uri: string, options: { deadline: AbortSignal }) => fetchMetadataText(uri, options),
  loadRemote: (request: { uri: string; ext: string; deadline: AbortSignal }) => itemRemoteImages.load(request),
  embeddedPictures: sharedEmbeddedPictures,
  sanitizeEmbedded: (bytes: Buffer, ext: string) =>
    sanitizeWithPlace(sharedSanitizer, { bytes, ext }).catch(() => ({
      status: 'unavailable' as const,
      message: 'sanitizer failed',
    })),
}

/** The Solana RPC reader, built from `SOLANA_RPC_URL` and its spacing, the same settings the collector reads. */
const solanaSettings = readSolanaMetadataSettings(process.env)
const solanaRpc = createSolanaRpc({
  rpcUrl: solanaSettings.rpcUrl,
  intervalMilliseconds: solanaSettings.rpcIntervalMilliseconds,
  log: failureLog,
})

/**
 * The metadata address of a Solana mint. A failed JSON-RPC call is a transient failure, so the caller answers 503.
 * shortcut: valve's proxy may serve Solana too, but valve has not confirmed it, so this reads `SOLANA_RPC_URL` only.
 *
 * @param address The store address of the mint (see `solanaItemAddress`).
 * @param options.deadline The request's deadline.
 * @returns The metadata address, or null when the mint names none.
 * @throws {TransientFailure} When the JSON-RPC read fails.
 */
async function solanaTokenUriOf(
  address: `0x${string}`,
  { deadline }: { deadline: AbortSignal },
): Promise<string | null> {
  const mint = solanaMintOfAddress(address)
  const addresses = await metadataAddressesByMint([mint], solanaRpc, deadline).catch(() => {
    throw new TransientFailure('solana read failed')
  })
  return addresses.get(mint) ?? null
}

/** The Solana item answer service. It has no contract reader: a Solana item is answered from its mint alone. */
const solanaAnswerer: ItemAnswerer = createItemImageService({
  readContract: NO_CONTRACT_READER,
  readSolanaTokenUri: solanaTokenUriOf,
  ...sharedPictureDependencies,
})

/** Answers one item request within the deadline it is given. */
type ItemAnswerer = (request: ItemImageRequest, deadline: AbortSignal) => Promise<ItemImageAnswer>

/** A request whose parts were checked. */
type ParsedItemRequest = ItemImageRequest & { caller: string | null }

/**
 * Check the three address parts. A chain segment that is not a chain id is not this route's, so the
 * caller passes it on. Anything else that is malformed is refused here, before any chain call.
 *
 * @param params The three address parts.
 * @param caller The caller's address, or null.
 * @returns The request, `not-this-route` to pass on, or `invalid` to refuse.
 */
function parseItemRequest(
  params: ItemRouteParams,
  caller: string | null,
): ParsedItemRequest | 'not-this-route' | 'invalid' {
  const chainMatch = CHAIN_SEGMENT.exec(params.chainId)
  if (!chainMatch) return 'not-this-route'
  if (!ADDRESS.test(params.address)) return 'invalid'
  const chainId = Number(chainMatch[1])
  const address = params.address as `0x${string}`
  if (params.tokenNumber === undefined) return { chainId, address, tokenNumber: null, caller }
  const tokenNumber = parseTokenNumber(params.tokenNumber)
  if (tokenNumber === null) return 'invalid'
  return { chainId, address, tokenNumber, caller }
}

/**
 * The address the caller is known by, through the same rule the plate budget uses.
 *
 * @param req The request.
 * @returns The caller's address, or null when it cannot be told apart.
 */
const callerOf = (req: Request): string | null => clientAddressOf(req, { header: config.clientAddressHeader })

/**
 * Charge one item request against the budgets. A refusal is sent by the caller.
 *
 * @param request The request.
 * @returns Null when it may proceed, or the refusal to send.
 */
function budgetRefusal(
  request: ParsedItemRequest,
): { status: number; retryAfterSeconds: number; message: string } | null {
  const itemKey = `${request.chainId}:${request.address.toLowerCase()}:${request.tokenNumber ?? 'collection'}`
  if (request.caller !== null && !callerLimiter.check(request.caller)) {
    return { status: 429, retryAfterSeconds: 60, message: 'Too many item image requests from this caller' }
  }
  if (!itemLimiter.check(itemKey)) {
    return { status: 429, retryAfterSeconds: 60, message: 'Too many item image requests for this item' }
  }
  return null
}

/**
 * A collection picture has no licence of its own, so its attribution headers say the licence is unknown and
 * name the contract it came from.
 *
 * @param res The response.
 * @param request The collection request.
 */
function setCollectionAttribution(res: Response, request: ParsedItemRequest): void {
  const headers = attributionHeaders({ uri: `eip155:${request.chainId}:${request.address}`, entryLicense: null })
  for (const [name, value] of Object.entries(headers)) res.set(name, value)
}

/**
 * Send a picture with the image security headers and a short lifetime, so a later invalidation reaches callers
 * within minutes.
 *
 * @param res The response.
 * @param picture The picture, sanitized.
 */
function sendItemPicture(res: Response, picture: StoredPicture): void {
  setImageSecurityHeaders(res)
  res.setHeader('Cache-Control', 'public, max-age=300')
  res.type(picture.mediaType).send(picture.bytes)
}

/** Send an answer that is not a picture. Unavailable answers are not kept by a cache. */
function sendNotPicture(res: Response, answer: Exclude<ItemImageAnswer, { kind: 'image' }>): void {
  if (answer.kind === 'unavailable') {
    refuse(res, { status: 503, retryAfterSeconds: 2, message: 'The item could not be read right now' })
    return
  }
  res.setHeader('Cache-Control', 'no-store')
  res.status(404).json({ error: 'not-found', reason: answer.reason })
}

/** The route parts of an item request. Without a token number the request asks for the collection picture. */
type ItemRouteParams = { chainId: string; address: string; tokenNumber?: string }

/**
 * The shared path of an item request once it is parsed: the stored copy, the budgets, the gate, the answer and
 * the store offer. The chain's reader is looked up inside the gate, so a request waits for its place first.
 *
 * @param res The response.
 * @param request The parsed request.
 * @param answerWith Answers the request within the deadline it is given.
 */
async function serveItemRequest(
  res: Response,
  request: ParsedItemRequest,
  answerWith: (deadline: AbortSignal) => Promise<ItemImageAnswer>,
): Promise<void> {
  const stored =
    request.tokenNumber === null
      ? null
      : await itemStore().serveStored({ ...request, tokenNumber: request.tokenNumber })
  if (stored) {
    sendItemPicture(res, stored)
    return
  }
  const refusal = budgetRefusal(request)
  if (refusal) {
    refuse(res, refusal)
    return
  }
  const deadline = AbortSignal.timeout(ITEM_REQUEST_DEADLINE_MS)
  const answer = await gate.run(() => answerWith(deadline), { key: request.caller ?? undefined })
  if (answer === GATE_FULL) {
    refuse(res, { status: 503, retryAfterSeconds: 2, message: 'Item images are busy' })
    return
  }
  if (answer.kind !== 'image') {
    sendNotPicture(res, answer)
    return
  }
  // A collection picture has no token number, so it is never stored; only items are.
  if (request.tokenNumber === null) {
    setCollectionAttribution(res, request)
  } else {
    // Not awaited: the store writes behind the response, and it never throws.
    void itemStore().offer({ ...request, tokenNumber: request.tokenNumber }, answer)
  }
  sendItemPicture(res, answer)
}

/**
 * Express handler for `GET /image/:chainId/:address/:tokenNumber` (the token picture) and, with no token number,
 * the collection picture of `/image/:chainId/:address` when that address has no token logo.
 *
 * @param req The request.
 * @param res The response.
 * @param next Passes the request on when it is not an item address.
 */
export const getItemImage: RequestHandler = async (req, res, next) => {
  const parsed = parseItemRequest(
    { chainId: req.params.chainId, address: req.params.address, tokenNumber: req.params.tokenNumber },
    callerOf(req),
  )
  if (parsed === 'not-this-route') return next()
  if (parsed === 'invalid') {
    res.status(400).json({ error: 'invalid-item-address' })
    return
  }
  const chain = offeredChain(parsed.chainId)
  if (!chain) {
    res.status(404).json({ error: 'unsupported-chain' })
    return
  }
  await serveItemRequest(res, parsed, async (deadline) =>
    answererFor(parsed.chainId, await readerFor(chain))(parsed, deadline),
  )
}

/**
 * Express handler for `GET /image/solana-501/:mint/item`: the picture of a Solana NFT, read from the metadata of its
 * mint. The two-part path is the token logo's, and the item needs no token number, so the third part is `item`.
 *
 * @param req The request.
 * @param res The response.
 */
export const getSolanaItemImage: RequestHandler = async (req, res) => {
  const address = solanaItemAddress(req.params.mint)
  if (!address) {
    res.status(400).json({ error: 'invalid-item-address' })
    return
  }
  const request: ParsedItemRequest = { chainId: SOLANA_ITEM_CHAIN_ID, address, tokenNumber: 0n, caller: callerOf(req) }
  await serveItemRequest(res, request, (deadline) => solanaAnswerer(request, deadline))
}

/**
 * Answers one item on a chain the way the route does, without its budget or gate. Prewarming uses it; the answer is
 * stored by the caller, as the route does.
 *
 * @param chainId The chain id.
 * @param request The item.
 * @returns The answer; `unavailable` when the chain is not configured.
 */
export async function answerItemPicture(chainId: number, request: ItemImageRequest): Promise<ItemImageAnswer> {
  const chain = offeredChain(chainId)
  if (!chain) return { kind: 'unavailable' }
  return answererFor(chainId, await readerFor(chain))(request, AbortSignal.timeout(ITEM_REQUEST_DEADLINE_MS))
}

/** The chains item pictures can be read on, computed once. */
const ITEM_CHAINS = itemChainList(process.env)

/**
 * Express handler for `GET /image/item-chains`: the chains item pictures can be read on, valve-served ones first.
 * It answers from a fixed list and probes nothing, so a request costs no chain call.
 *
 * @param _req The request.
 * @param res The response.
 */
export const getItemChains: RequestHandler = (_req, res) => {
  res.setHeader('Cache-Control', `public, max-age=${config.cacheSeconds}`)
  res.json(ITEM_CHAINS)
}
