/**
 * @module server/image/item-handlers
 * `GET /image/:chainId/:address/:tokenNumber`: the picture of one item (an ERC-721 or ERC-1155 token).
 * The address and token number are checked before any chain call. A chain read, a metadata download
 * and a picture load each have a limit, and every answer that is not a picture is kept for a while.
 */
import type { Request, RequestHandler, Response } from 'express'
import config from '../../../config'
import { createConcurrencyGate, GATE_FULL } from './concurrency-gate'
import { createRateLimiter } from './rate-limit'
import { clientAddressOf } from './client-address'
import { setImageSecurityHeaders } from './headers'
import { createRemoteImageLoader, sharedSanitizer } from './remote-image'
import { sanitizeWithPlace } from './sanitizer-pool'
import { refuse } from './refusal'
import { fetch as projectFetch } from '../../fetch'
import { createChainReader, type ContractReader } from '../../item-image/chain-reader'
import {
  createEmbeddedPictureCache,
  createItemImageService,
  type ItemImageAnswer,
  type ItemImageRequest,
} from '../../item-image/item-image'
import { fetchMetadataText } from '../../item-image/item-metadata'
import { itemStore, type StoredPicture } from '../../item-image/item-store'
import { parseTokenNumber } from '../../item-image/token-number'

/** Time one chain call may take, per RPC address, in milliseconds. */
export const ITEM_CHAIN_TIMEOUT_MS = 5000

/** Most gas one item read may use. It bounds a contract that computes its token URI on chain. */
export const ITEM_READ_GAS_CAP = 8_000_000n

/** Item images drawn at once. More wait in line; past the line, 503. */
export const ITEM_CONCURRENCY = 4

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
const gate = createConcurrencyGate({ limit: ITEM_CONCURRENCY })

/**
 * Remote pictures of items. It has its own loader, because it fetches through the project fetch, which reads
 * `ipfs://` addresses through the gateways. The shared loader's fetch does not, so those pictures never loaded.
 */
const itemRemoteImages = createRemoteImageLoader({
  sanitizer: sharedSanitizer,
  fetchImpl: projectFetch as typeof fetch,
})

/** Readers, one per chain, built on first use. */
const readers = new Map<number, ContractReader>()

/**
 * The reader for a chain, or undefined when the chain is not configured. The chain list loads on
 * first use, because importing it starts the terminal view.
 *
 * @param chainId The chain id.
 * @returns The reader, or undefined.
 */
async function readerFor(chainId: number): Promise<ContractReader | undefined> {
  const existing = readers.get(chainId)
  if (existing) return existing
  const { default: loadChains } = await import('../../chains')
  const chain = Object.values(loadChains()).find((candidate) => candidate.id === chainId)
  if (!chain) return undefined
  const reader = createChainReader({ chain, timeoutMs: ITEM_CHAIN_TIMEOUT_MS, gasCap: ITEM_READ_GAS_CAP })
  readers.set(chainId, reader)
  return reader
}

/** Sanitized embedded pictures, one cache for every chain, so the memory limit is not multiplied by the chain count. */
const sharedEmbeddedPictures = createEmbeddedPictureCache(() => Date.now())

/** The item image services, one per chain, built on first use from that chain's reader. Each keeps its caches. */
const answerers = new Map<number, (request: ItemImageRequest) => Promise<ItemImageAnswer>>()

/**
 * The item image service for a chain. The reader is the chain's own, so the service needs no lookup of its own.
 *
 * @param chainId The chain id.
 * @param reader The chain's reader.
 * @returns The service that answers requests on that chain.
 */
function answererFor(chainId: number, reader: ContractReader): (request: ItemImageRequest) => Promise<ItemImageAnswer> {
  const existing = answerers.get(chainId)
  if (existing) return existing
  const answer = createItemImageService({
    readContract: (_chainId, read) => reader(read),
    fetchText: (uri) => fetchMetadataText(uri),
    loadRemote: (request) => itemRemoteImages.load(request),
    embeddedPictures: sharedEmbeddedPictures,
    sanitizeEmbedded: (bytes, ext) =>
      sanitizeWithPlace(sharedSanitizer, { bytes, ext }).catch(() => ({
        status: 'unavailable' as const,
        message: 'sanitizer failed',
      })),
  })
  answerers.set(chainId, answer)
  return answer
}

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
  params: { chainId: string; address: string; tokenNumber: string },
  caller: string | null,
): ParsedItemRequest | 'not-this-route' | 'invalid' {
  const chainMatch = CHAIN_SEGMENT.exec(params.chainId)
  if (!chainMatch) return 'not-this-route'
  const tokenNumber = parseTokenNumber(params.tokenNumber)
  if (!ADDRESS.test(params.address) || tokenNumber === null) return 'invalid'
  return { chainId: Number(chainMatch[1]), address: params.address as `0x${string}`, tokenNumber, caller }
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
  const itemKey = `${request.chainId}:${request.address.toLowerCase()}:${request.tokenNumber}`
  if (request.caller !== null && !callerLimiter.check(request.caller)) {
    return { status: 429, retryAfterSeconds: 60, message: 'Too many item image requests from this caller' }
  }
  if (!itemLimiter.check(itemKey)) {
    return { status: 429, retryAfterSeconds: 60, message: 'Too many item image requests for this item' }
  }
  return null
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

/**
 * Express handler for `GET /image/:chainId/:address/:tokenNumber`.
 *
 * @param req The request.
 * @param res The response.
 * @param next Passes the request on when it is not an item address.
 */
export const getItemImage: RequestHandler<{ chainId: string; address: string; tokenNumber: string }> = async (
  req,
  res,
  next,
) => {
  const parsed = parseItemRequest(req.params, callerOf(req))
  if (parsed === 'not-this-route') return next()
  if (parsed === 'invalid') {
    res.status(400).json({ error: 'invalid-item-address' })
    return
  }
  const reader = await readerFor(parsed.chainId)
  if (!reader) {
    res.status(404).json({ error: 'unsupported-chain' })
    return
  }
  const stored = await itemStore().serveStored(parsed)
  if (stored) {
    sendItemPicture(res, stored)
    return
  }
  const refusal = budgetRefusal(parsed)
  if (refusal) {
    refuse(res, refusal)
    return
  }
  const answer = await gate.run(() => answererFor(parsed.chainId, reader)(parsed))
  if (answer === GATE_FULL) {
    refuse(res, { status: 503, retryAfterSeconds: 2, message: 'Item images are busy' })
    return
  }
  if (answer.kind !== 'image') {
    sendNotPicture(res, answer)
    return
  }
  // Not awaited: the store writes behind the response, and it never throws.
  void itemStore().offer(parsed, answer)
  sendItemPicture(res, answer)
}
