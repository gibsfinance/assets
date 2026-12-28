/**
 * @module image/handlers
 * Express handlers for token image serving: lookup, format validation, resize, and fallback.
 *
 * Image lookup flow: getListImage → getListTokens (DB query via applyOrder or direct drizzle)
 * → validateOutputFormat → sendImage (redirect/serve decision via classifyImageServe).
 *
 * Query params: `?as=webp` converts output format, `?only=vector` filters source type,
 * `?mode=link` forces redirect to source URI. Path extension (`.webp`) is equivalent to `?as=`.
 *
 * `getImageByHash` is addressed by `image_hash`, which is derived from the content: a keccak256
 * of the downloaded bytes, the source address and the extension, taken before sanitizing. It is
 * NOT a hash of the bytes served (`image.content_sha256` is that). A different download gets a
 * different key, so the row behind a key changes only if the sanitizer's output for the very same
 * download changes. On that footing both it and any resized variant of it
 * carry a year-long, immutable cache-control (see `CachePolicy` in `./resize`) instead of the
 * configured, shorter, default.
 *
 * Bytes are read through `withImageBytes`: from the row for an image not yet exported to the
 * image store, from the store otherwise. A route fetches them once, before it decides how to
 * answer, so `sendImage` and `maybeResize` see the same row shape in every state of the migration. The best-guess
 * network route also sets `RESOLVED_CHAIN_HEADER` on success, naming the chain identifier a bare
 * numeric request actually resolved to.
 */
import * as viem from 'viem'
import httpErrors, { HttpError } from 'http-errors'
import * as path from 'path'
import { imageMode } from '../../db/tables'
import type { ChainId } from '@gibs/utils'
import * as utils from '../../utils'
import * as db from '../../db'
import type { Image, ListOrder, ListOrderItem, ListToken, List, Token } from '../../db/schema-types'
import { type Request, type RequestHandler, type Response } from 'express'
import _ from 'lodash'
import { type ParsedQs } from 'qs'
import { getDefaultListOrderId } from '../../db/sync-order'
import { type ImageModeParam } from '../../types'
import {
  maybeResize,
  parseResizeParams,
  cacheControlFor,
  cachePolicyForOriginal,
  stripRootSvgDimensions,
  type CachePolicy,
  type ResizeParams,
} from './resize'
import { clientAddressOf } from './client-address'
import { servableExt } from '../../image-format'
import config from '../../../config'
import { attributionHeaders, resolveAttribution } from './attribution'
import { getDrizzle } from '../../db/drizzle'
import { eq, and, inArray, sql as dsql, type SQL } from 'drizzle-orm'
import * as s from '../../db/schema'
import { toCAIP2, namespaceOf, isBareNumeric, resolveChainIdAgainstStored, resolveChainIdAlias } from '../../chain-id'
import { RESOLVED_CHAIN_HEADER, setImageSecurityHeaders } from './headers'
import { withImageBytes } from '../../image-store/image-bytes'
import { imageColumnsWithoutStoredBytes } from '../../db/image-columns'

export { RESOLVED_CHAIN_HEADER }

/** Chain-id namespaces whose token addresses are Ethereum-Virtual-Machine hex. */
const EVM_NAMESPACES = new Set(['eip155', 'asset'])

/** A non-Ethereum-Virtual-Machine token identifier: bounded, rejects obvious garbage. */
const NON_EVM_TOKEN_ID_REGEX = /^[A-Za-z0-9]{2,128}$/

/**
 * Validate a token address for its chain. Ethereum-Virtual-Machine chains
 * (eip155/asset) require a hex address; every other namespace (Solana base58,
 * Tron base58, future Sui object ids, ...) accepts a bounded token identifier
 * and lets the database lookup decide. The bound only rejects obvious garbage
 * so an unservable request still returns 400 instead of an empty 200. Keyed on
 * the eip155/asset namespaces explicitly (not namespaceToNetworkType, which
 * defaults unknown namespaces to evm) so it stays correct for future non-EVM
 * namespaces.
 *
 * A BARE number names no namespace, so neither shape can be ruled out: `/image/501/`
 * is Solana (solana-501) and wants base58, while `/image/1/` is Ethereum and wants
 * hex. Assuming eip155 rejected every base58 address reachable through a bare id,
 * and `/stats` hands out exactly those bare ids. Both shapes are therefore accepted
 * when the namespace is unstated, which trades a 400 for a 404 on a wrong-shaped
 * address — the lookup still refuses to serve it, and "no such token" is the more
 * accurate answer than "malformed request". Resolving the namespace properly would
 * mean a database round trip on every image request; this stays free.
 */
export const isValidTokenAddress = (chainId: ChainId, address: string): boolean => {
  const raw = String(chainId)
  if (isBareNumeric(raw)) return viem.isAddress(address) || NON_EVM_TOKEN_ID_REGEX.test(address)
  const namespace = namespaceOf(toCAIP2(raw))
  if (EVM_NAMESPACES.has(namespace)) return viem.isAddress(address)
  return NON_EVM_TOKEN_ID_REGEX.test(address)
}

export const getListTokens = async ({
  chainId,
  address,
  listOrderId,
  exts,
  providerKey,
  listKey,
  license,
}: {
  chainId: ChainId
  address: string
  listOrderId?: viem.Hex | null
  exts?: string[]
  providerKey?: string[]
  listKey?: string[]
  /**
   * Opt-in licence allowlist (`?license=`), matched case-insensitively. When
   * given, only list_token rows whose EFFECTIVE licence is in this set are
   * candidates for `applyOrder`'s ranking — applied here, at the same funnel as
   * `providerKey`/`listKey`, so the filter narrows candidates BEFORE a winner is
   * picked rather than after, and a caller gets the best LICENSED image rather
   * than a 404 because the top-ranked image was unlicensed.
   */
  license?: string[]
}) => {
  const networkId = utils.chainIdToNetworkId(chainId)
  const drizzle = getDrizzle()

  // Build WHERE conditions
  const conditions: SQL[] = [eq(s.token.networkId, networkId), eq(s.token.providedId, address)]
  if (exts?.length) {
    conditions.push(inArray(s.image.ext, exts))
  }
  if (providerKey?.length) {
    conditions.push(inArray(s.provider.key, providerKey))
  }
  if (listKey?.length) {
    conditions.push(inArray(s.list.key, listKey))
  }
  if (license?.length) {
    conditions.push(
      inArray(
        dsql`lower(${s.listToken.license})`,
        license.map((value) => value.toLowerCase()),
      ),
    )
  }
  const whereClause = and(...conditions)!

  const effectiveOrderId = listOrderId ?? getDefaultListOrderId()
  if (effectiveOrderId) {
    const rows = await db.applyOrder(effectiveOrderId, whereClause, 'provider', undefined, { includeContent: true })
    return {
      filter: { networkId, providedId: address },
      img: rows[0] as
        (Record<string, unknown> & Image & Token & ListOrder & ListOrderItem & ListToken & List) | undefined,
    }
  }

  // No ordering — simple query
  const [row] = await drizzle
    .select({
      provider: s.provider,
      list: s.list,
      list_token: s.listToken,
      token: s.token,
      image: imageColumnsWithoutStoredBytes,
    })
    .from(s.provider)
    .rightJoin(s.list, eq(s.list.providerId, s.provider.providerId))
    .rightJoin(s.listToken, eq(s.listToken.listId, s.list.listId))
    .rightJoin(s.token, eq(s.token.tokenId, s.listToken.tokenId))
    .rightJoin(s.image, eq(s.image.imageHash, s.listToken.imageHash))
    .where(whereClause)
    .limit(1)

  // Flatten the joined row into a single object. Both `provider` and `list` carry
  // `key` and `name` columns, so spreading `list` after `provider` overwrites the
  // provider's key and name with the list's — `img.key` on this path names the
  // LIST, not the provider. Read the provider key out first, under its own name,
  // before the spread destroys it, the way applyOrder's SQL already aliases it as
  // "providerKey". Never read `img.key` for provider identity on this path.
  //
  // `list` and `list_token` both carry a `license` column, and `list_token` is
  // spread last, so `img.license` already lands on the entry's EFFECTIVE licence
  // — the one attribution headers must report. The list's own registered
  // licence/url/attribution would otherwise be lost in that collision (license)
  // or simply unreachable under a distinguishing name (url/attribution), so all
  // three are read out separately, under the same "list*" names `applyOrder`'s
  // raw SQL aliases them to, keeping both query paths one shape.
  const img = row
    ? {
        ...row.provider,
        ...row.list,
        ...row.list_token,
        ...row.token,
        ...row.image,
        providerKey: row.provider?.key,
        listLicense: row.list?.license,
        listLicenseUrl: row.list?.licenseUrl,
        listAttribution: row.list?.attribution,
      }
    : undefined

  return {
    filter: { networkId, providedId: address },
    img: img as
      | (Image &
          Token &
          ListOrder &
          ListOrderItem &
          ListToken &
          List & {
            providerKey?: string
            listLicense?: string | null
            listLicenseUrl?: string | null
            listAttribution?: string | null
          })
      | undefined,
  }
}

export const getNetworkIcon = async (chainId: ChainId, exts?: string[]) => {
  const networkId = utils.chainIdToNetworkId(chainId)
  const drizzle = getDrizzle()

  const conditions: SQL[] = [eq(s.network.networkId, networkId)]
  if (exts?.length) {
    conditions.push(inArray(s.image.ext, exts))
  }

  const [row] = await drizzle
    .select({ image: imageColumnsWithoutStoredBytes, network: s.network })
    .from(s.image)
    .leftJoin(s.network, eq(s.network.imageHash, s.image.imageHash))
    .where(and(...conditions))
    .limit(1)

  return {
    filter: { networkId },
    // The network row records which collector supplied its icon as
    // `imageProviderKey`, but everything downstream reads `providerKey`. Without
    // this the provider never reached attribution for a network icon at all, and
    // the licence came out right only because the old local path happened to name
    // its source - which stopped being true the moment that path became a public
    // address. The token path above had the same gap and closed it the same way.
    img: row ? ({ ...row.image, ...row.network, providerKey: row.network?.imageProviderKey } as any) : undefined,
  }
}

type FilenameParts = {
  filename: string
  ext?: string
  exts?: string[]
}

export const extFilter = new Map<string, string[]>([
  ['.raster', ['.png', '.jpg', '.jpeg', '.webp', '.gif']],
  ['.vector', ['.svg', '.xml']],
])

/** Maps user-facing format names to concrete file extensions */
export const formatToExts = new Map<string, string[]>([
  ['vector', ['.svg', '.svg+xml', '.xml']],
  ['svg', ['.svg', '.svg+xml']],
  ['webp', ['.webp']],
  ['png', ['.png']],
  ['jpg', ['.jpg', '.jpeg']],
  ['jpeg', ['.jpg', '.jpeg']],
  ['gif', ['.gif']],
  ['raster', ['.png', '.jpg', '.jpeg', '.webp', '.gif']],
])

export const splitExt = (filename: string): FilenameParts => {
  const ext = path.extname(filename)
  if (!ext) {
    return {
      filename,
    }
  }
  const exts = extFilter.get(ext) || [ext]
  return {
    filename: filename.split(ext).join(''),
    ext,
    exts,
  }
}

/** Parse ?only= query param into source extension filter */
export const parseTypeFilter = (query: string | ParsedQs | (string | ParsedQs)[] | undefined): string[] | undefined => {
  if (!query) return undefined
  const raw = _.isString(query) ? query.toLowerCase() : ''
  if (!raw) return undefined
  const exts = formatToExts.get(raw)
  return exts ?? undefined
}

export const CONVERTIBLE_RASTER = new Set(['.png', '.webp', '.jpg', '.jpeg', '.gif', '.avif'])
export const SVG_EXTS = new Set(['.svg', '.svg+xml'])

/**
 * Validate whether the requested output format is compatible with the source image.
 * Returns null if valid, or an error string describing the incompatibility.
 */
export const validateOutputFormat = (sourceExt: string, outputExt: string): string | null => {
  const isSvgSource = SVG_EXTS.has(sourceExt)
  const wantsSvg = outputExt === '.svg' || outputExt === '.svg+xml'
  if (wantsSvg && !isSvgSource) {
    return 'no SVG available for this token'
  }
  const wantsRaster = CONVERTIBLE_RASTER.has(outputExt)
  if (!wantsRaster && !wantsSvg) {
    return `unsupported output format ${outputExt}`
  }
  return null
}

const getListImage =
  (parseOrder: boolean) =>
  async ({
    chainId: requestedChainId,
    address: addressParam,
    order: orderParam,
    typeFilter,
    providerKey,
    listKey,
    license,
  }: {
    chainId: ChainId
    address: string
    order?: string
    typeFilter?: string[]
    providerKey?: string[]
    listKey?: string[]
    license?: string[]
  }): Promise<{ img: Image & Record<string, unknown>; outputExt: string | null }> => {
    if (!requestedChainId) {
      throw httpErrors.BadRequest('chainId')
    }
    // ARC-25 aliases (4160, 416001) name algorand-283; apply before the address check,
    // which depends on the namespace, and before the network hash is derived.
    const chainId = resolveChainIdAlias(requestedChainId)
    const { filename: address, ext: requestedExt } = splitExt(addressParam)
    if (!isValidTokenAddress(chainId, address)) {
      throw httpErrors.BadRequest('address')
    }
    const outputExt = requestedExt ?? null
    const listOrderId = parseOrder && orderParam ? await db.getListOrderId(orderParam as string) : null
    const { img } = await getListTokens({
      chainId,
      address,
      listOrderId,
      exts: typeFilter,
      providerKey,
      listKey,
      license,
    })
    if (!img) {
      throw httpErrors.NotFound('list image missing')
    }
    // Validate format compatibility
    if (outputExt) {
      const formatError = validateOutputFormat(img.ext, outputExt)
      if (formatError) {
        const status = formatError.startsWith('unsupported') ? 406 : 404
        throw status === 406 ? httpErrors.NotAcceptable(formatError) : httpErrors.NotFound(formatError)
      }
    }
    return { img: await withImageBytes(img), outputExt }
  }

/** Convert Express query param to a flat string array, handling string, array, and object shapes */
export const queryStringToList = (query: string | ParsedQs | (string | ParsedQs)[] | undefined): string[] => {
  if (!query) {
    return []
  }
  if (_.isString(query)) {
    return [...query.split(',')].filter((v) => v.trim())
  }
  if (Array.isArray(query)) {
    return _.map(query, (v) => v.toString())
  }
  return query
    .toString()
    .split(',')
    .filter((v) => v.trim())
}

/**
 * Serve an image the way every image route does: the resized, converted or plated variant when the
 * request asks for one and it can be made, else the original. One funnel, so the plate budget sees
 * the same caller and the original gets the same cache policy on every route.
 *
 * The original's policy comes from `cachePolicyForOriginal`: a request that carries plate parameters
 * is never `content-addressed`, and one whose plate could not be produced is `no-store`. Without
 * that, `/image/direct/<hash>?bg=ffffff` could answer with the plain image and keep it for a year.
 */
const respondWithImage = async ({
  req,
  res,
  img,
  params,
  routePolicy = 'mutable',
}: {
  req: Request
  res: Response
  img: Image & Record<string, any>
  params: ResizeParams | null
  routePolicy?: CachePolicy
}) => {
  const clientAddress = clientAddressOf(req, { header: config.clientAddressHeader })
  if (await maybeResize({ res, img, params, cachePolicy: routePolicy, clientAddress })) return
  const mode = resolveImageMode(req.query.mode as ImageModeParam | null | undefined)
  sendImage(res, img, mode, cachePolicyForOriginal({ res, params, cachePolicy: routePolicy }))
}

/** Query filters that narrow which image may answer. A stand-in picture has no such metadata, so it may not answer them. */
const RESTRICTING_FILTERS = ['license', 'providerKey', 'listKey', 'only'] as const

/**
 * Whether a request names a filter that narrows the answer. The collection picture is used only when none is named.
 *
 * @param query The request's query string.
 * @returns True when any restricting filter is present.
 */
export const hasRestrictingFilter = (query: Request['query']): boolean =>
  RESTRICTING_FILTERS.some((name) => query[name] !== undefined)

/** The list image a lookup found, with the path extension that asks for a conversion. */
type ListImageLookup = Awaited<ReturnType<ReturnType<typeof getListImage>>>

/** Send a found list image, with its resize parameters. */
const serveListImage = async (req: Request, res: Response, result: ListImageLookup): Promise<void> => {
  // Path extension (.webp, .png) = output format conversion. Parsed once and
  // passed explicitly — Express 5 re-parses req.query on every access, so a
  // mutation written into it never reaches maybeResize.
  const params = parseResizeParams({ query: req.query, pathExt: result.outputExt })
  await respondWithImage({ req, res, img: result.img, params })
}

export const getImage =
  (parseOrder: boolean, fallback?: RequestHandler): RequestHandler =>
  async (req, res, next) => {
    const lookup = getListImage(parseOrder)({
      chainId: req.params.chainId,
      address: req.params.address,
      order: req.params.order,
      typeFilter: parseTypeFilter(req.query.only),
      providerKey: queryStringToList(req.query.providerKey),
      listKey: queryStringToList(req.query.listKey),
      license: queryStringToList(req.query.license),
    })
    // Without a fallback, or with a restricting filter, the lookup's own error stands: a filtered request must
    // not receive an image that ignores its filter.
    if (!fallback || hasRestrictingFilter(req.query)) return serveListImage(req, res, await lookup)
    // No token logo for this address: the fallback (the collection picture) may answer.
    const result = await lookup.catch(ignoreNotFound)
    // A fallback that passes the request on must not reach the network route below, which would answer with the
    // chain's logo: the request ends in the original 404.
    if (!result) return fallback(req, res, (error?: unknown) => next(error ?? httpErrors.NotFound('image not found')))
    return serveListImage(req, res, result)
  }

export const getImageAndFallback: RequestHandler = async (req, res, next) => {
  const providerKey = queryStringToList(req.query.providerKey)
  const listKey = queryStringToList(req.query.listKey)
  const license = queryStringToList(req.query.license)
  const typeFilter = parseTypeFilter(req.query.only)
  let result = await getListImage(true)({
    chainId: req.params.chainId,
    address: req.params.address,
    order: req.params.order,
    typeFilter,
    providerKey,
    listKey,
    license,
  }).catch(ignoreNotFound)
  if (!result) {
    result = await getListImage(false)({
      chainId: req.params.chainId,
      address: req.params.address,
      typeFilter,
      providerKey,
      listKey,
      license,
    }).catch(ignoreNotFound)
  }
  if (!result) return next(httpErrors.NotFound('image not found'))
  const { img, outputExt } = result
  // Same explicit-options path as getImage — this handler used to write the
  // wrong query key (`format` instead of `as`), so the conversion never fired.
  const params = parseResizeParams({ query: req.query, pathExt: outputExt })
  await respondWithImage({ req, res, img, params })
}

/**
 * The cache lifetime for `/image/direct/<hash>`. Immutable for a year only when the stored bytes
 * can never be rewritten by our own tools, which is every row except a vector one (see
 * `resanitizeImages`, which rewrites vector bytes and keeps the address).
 */
export const directRoutePolicy = (ext: string): CachePolicy => (SVG_EXTS.has(ext) ? 'mutable' : 'content-addressed')

export const getImageByHash: RequestHandler = async (req, res, next) => {
  // The path extension here is a SOURCE filter (hash.svg → serve only if the
  // stored image is an SVG), not an output conversion.
  const { filename, exts } = splitExt(req.params.imageHash)
  const conditions: SQL[] = [eq(s.image.imageHash, filename)]
  // Bare hashes have no extension — guard here at the funnel: inArray with an
  // undefined list built invalid SQL and turned the documented form into a 500.
  if (exts?.length) {
    conditions.push(inArray(s.image.ext, exts))
  }
  const drizzle = getDrizzle()
  const [row] = await drizzle
    .select(imageColumnsWithoutStoredBytes)
    .from(s.image)
    .where(and(...conditions))
    .limit(1)
  if (!row) {
    return next(httpErrors.NotFound('image not found'))
  }
  const image = (await withImageBytes(row)) as Image
  if (!imageSatisfiesLicense(image, queryStringToList(req.query.license))) {
    return next(httpErrors.NotFound('image not available under the requested license'))
  }
  const params = parseResizeParams({ query: req.query })
  // The key in the URL is derived from the downloaded bytes (and their source address), so a new
  // download never lands on an old key. A year-long, immutable cache is honest for a raster row,
  // which no tool of ours rewrites. It is not honest for a vector row: `images resanitize` rewrites
  // a vector row's bytes under the same key whenever the sanitizer is fixed, and a cache holding
  // the old bytes for a year would keep serving what the fix removed. Vector rows therefore get the
  // ordinary lifetime. Both the un-resized original and any resized or transcoded variant
  // maybeResize serves carry the same policy.
  await respondWithImage({ req, res, img: image, params, routePolicy: directRoutePolicy(image.ext) })
}

/**
 * Resolve a network-icon chain id the way the token-list endpoints do. A bare number
 * names no namespace, and toCAIP2 assumes eip155 — so `/image/354` asked for eip155-354,
 * matched no row, and answered 404, while `/networks` kept advertising polkadot-354's
 * icon under the very same bare 354. Matching the number against the networks actually
 * stored lets the two paths name the same network. A number genuinely shared by several
 * populated namespaces is reported as a 400 rather than resolved to one arbitrarily. An
 * explicitly namespaced request is already an assertion about namespace, so it passes
 * through untouched and pays no lookup. This mirrors tokensByChain and the provider-list
 * handler; see resolveChainIdAgainstStored.
 */
const resolveNetworkChainId = async (chainId: string): Promise<string> => {
  const aliased = resolveChainIdAlias(chainId)
  if (aliased !== chainId) return aliased
  if (!isBareNumeric(chainId)) return chainId
  const storedCandidates = await db.getChainIdsByReference(chainId)
  const resolution = resolveChainIdAgainstStored(chainId, storedCandidates)
  if (resolution.status === 'ambiguous') {
    throw httpErrors.BadRequest(
      `ambiguous chainId "${chainId}" — it exists in several namespaces (${resolution.candidates.join(', ')}); request one explicitly`,
    )
  }
  return resolution.chainId
}

/**
 * Combine the two source filters the network route accepts: the path extension
 * (`/image/369.svg`) and `?only=`. Both narrow the same candidate set, so a source
 * must satisfy both. Returns undefined when neither is given (no filter), and an
 * empty list when they exclude each other (nothing can match).
 */
export const intersectSourceFilters = (
  pathExts: string[] | undefined,
  onlyExts: string[] | undefined,
): string[] | undefined => {
  if (!pathExts) return onlyExts
  if (!onlyExts) return pathExts
  return pathExts.filter((ext) => onlyExts.includes(ext))
}

const bestGuessNeworkImage = async (
  chainIdParam: string,
  { typeFilter }: { typeFilter?: string[] } = {},
): Promise<{ img: Image & Record<string, unknown>; resolvedChainId: string }> => {
  const { filename: chainId, exts: pathExts } = splitExt(chainIdParam)
  const exts = intersectSourceFilters(pathExts, typeFilter)
  // An empty list means the two filters exclude each other. getNetworkIcon treats an
  // empty list as "no filter", so refuse here rather than serve whatever icon exists.
  if (exts && exts.length === 0) {
    throw httpErrors.NotFound('best guess network image not found')
  }
  const resolvedChainId = await resolveNetworkChainId(chainId)
  const { img } = await getNetworkIcon(resolvedChainId, exts)
  if (!img) {
    throw httpErrors.NotFound('best guess network image not found')
  }
  return { img: await withImageBytes(img), resolvedChainId }
}

/**
 * Whether one already-chosen image satisfies a caller's `?license=` request.
 *
 * The list routes narrow their candidates before ranking, so they never reach a
 * choice they then have to refuse. The network and content-addressed routes have
 * no candidates to narrow: a network has one icon, and a hash names one set of
 * bytes. For them the only honest answers are this image or not found - never an
 * image outside the licences the caller asked for, which is the whole promise of
 * the filter. The licence is resolved exactly as the response headers resolve it,
 * so the filter and x-license can never disagree, and an unknown licence never
 * satisfies a request for a named one.
 */
export const imageSatisfiesLicense = (
  img: { uri?: string | null; providerKey?: string | null },
  requested: string[] | undefined,
): boolean => {
  if (!requested?.length) return true
  const { license } = resolveAttribution({ providerKey: img.providerKey, uri: img.uri })
  if (license === 'unknown') return false
  const wanted = new Set(requested.map((value) => value.toLowerCase()))
  return wanted.has(license.toLowerCase())
}

export const bestGuessNetworkImageFromOnOnChainInfo: RequestHandler = async (req, res, _next) => {
  const { img, resolvedChainId } = await bestGuessNeworkImage(req.params.chainId, {
    typeFilter: parseTypeFilter(req.query.only),
  })
  // A caller who gets a 200 cannot otherwise tell an exact match from an
  // approximation — worse than an outright 404 for a page identifying a chain
  // to a user. Set before serving, so it rides on every success shape below
  // (redirect, resized variant, or the original).
  if (!imageSatisfiesLicense(img, queryStringToList(req.query.license))) {
    throw httpErrors.NotFound('no network image under the requested license')
  }
  res.set(RESOLVED_CHAIN_HEADER, resolvedChainId)
  // Note: a path extension on the network route is a source filter (handled in
  // bestGuessNeworkImage), not an output conversion — so no pathExt here.
  const params = parseResizeParams({ query: req.query })
  await respondWithImage({ req, res, img, params })
}

/** Swallow 404 errors (return null), re-throw anything else */
export const ignoreNotFound = (err: HttpError) => {
  if (err.status === 404) {
    return null
  }
  throw err
}

export type KeyFilterQuery = {
  providerKey: string | string[]
  listKey: string | string[]
  license: string | string[]
}

export const tryMultiple: RequestHandler<
  any,
  any,
  any,
  { i: string | string[]; mode: ImageModeParam; as?: string; only?: string } & KeyFilterQuery
> = async (req, res, next) => {
  const { i } = req.query
  let images: string[] = []
  if (Array.isArray(i)) images = i.map((i) => i.toString())
  else if (i) {
    images = [i.toString()]
  }
  const params = parseResizeParams({ query: req.query })
  for (const i of images) {
    if (!_.isString(i)) {
      return next(httpErrors.NotAcceptable('invalid i'))
    }
    const [chainId, address, order] = i.split('/')
    if (!address) {
      const result = await bestGuessNeworkImage(chainId, { typeFilter: parseTypeFilter(req.query.only) }).catch(
        ignoreNotFound,
      )
      if (!result) continue
      return respondWithImage({ req, res, img: result.img, params })
    }
    if (order && order.length !== 64 /* check if hex */) {
      return next(httpErrors.NotAcceptable('invalid order'))
    }
    const providerKey = queryStringToList(req.query.providerKey)
    const listKey = queryStringToList(req.query.listKey)
    const license = queryStringToList(req.query.license)
    const typeFilter = parseTypeFilter(req.query.only)
    // Pass the raw segment like the path handlers do — chainIdToNetworkId owns
    // the conversion, so prefixed (eip155-369) and bare (369) forms both work.
    // Number() here turned prefixed ids into NaN and 400'd the request.
    let result = await getListImage(true)({
      chainId,
      address,
      order,
      typeFilter,
      providerKey,
      listKey,
      license,
    }).catch(ignoreNotFound)
    if (!result) {
      result = await getListImage(false)({
        chainId,
        address,
        typeFilter,
        providerKey,
        listKey,
        license,
      }).catch(ignoreNotFound)
    }
    if (result) {
      return respondWithImage({ req, res, img: result.img, params })
    }
  }
  return next(httpErrors.NotFound('image not found from list'))
}

export const resolveImageMode = (mode: ImageModeParam | null | undefined): ImageModeParam => {
  if (!mode) {
    return imageMode.SAVE
  }
  if (mode === imageMode.LINK) {
    return imageMode.LINK
  }
  return imageMode.SAVE
}

export const MIN_SERVABLE_RASTER_SIZE = 200

export type ImageServeDecision = 'redirect' | 'serve' | 'unavailable'

/** Decide how to serve an image: redirect to source, serve content, or 404 */
export const classifyImageServe = (
  img: { ext: string; content: Buffer | null; uri: string | null },
  mode: string,
): ImageServeDecision => {
  const isSvg = img.ext === '.svg' || img.ext === '.svg+xml'
  const hasContent = img.content && img.content.length > 0
  const isTooSmall = hasContent && !isSvg && img.content!.length < MIN_SERVABLE_RASTER_SIZE
  const hasRedirectUri = img.uri && img.uri.startsWith('http')

  if ((mode === imageMode.LINK || !hasContent || isTooSmall) && hasRedirectUri) {
    return 'redirect'
  }
  if (!hasContent || isTooSmall) {
    return 'unavailable'
  }
  return 'serve'
}

export const sendImage = (
  res: Response,
  img: Image & {
    providerKey?: string
    /** The list_token row's precomputed effective licence, when a list_token is known. */
    license?: string | null
    listLicense?: string | null
    listLicenseUrl?: string | null
    listAttribution?: string | null
  },
  mode: ImageModeParam,
  cachePolicy: CachePolicy = 'mutable',
) => {
  const decision = classifyImageServe(img, mode)
  // attributionHeaders() normalizes img.uri itself — an absolute submodule
  // filesystem path, an http(s)/ipfs uri, or a data: uri all resolve to the
  // right x-source-uri/x-uri (or no uri header at all) from the raw value.
  // `img.license` is the list_token's EFFECTIVE licence when one was joined —
  // network icons and the content-addressed route carry no such field, so this
  // is simply undefined there and attributionHeaders falls back to resolving
  // from the address, exactly as before.
  const headers = attributionHeaders({
    uri: img.uri,
    providerKey: img.providerKey,
    entryLicense: img.license,
    listLicense: img.listLicense,
    listLicenseUrl: img.listLicenseUrl,
    listAttribution: img.listAttribution,
  })
  if (decision === 'redirect') {
    // A caller sent away to fetch from the source directly still needs to know
    // its licence and provenance — arguably more than one served our own bytes,
    // since they are about to leave for a third-party host entirely. Without
    // this, every link-only image (every DeBank address, by design) would
    // redirect with none of the headers /terms promises on every response.
    for (const [name, value] of Object.entries(headers)) {
      res.set(name, value)
    }
    // A redirect that stands in for a plate that could not be made must not be kept either.
    if (cachePolicy === 'no-store') res.set('cache-control', cacheControlFor(cachePolicy))
    return res.redirect(img.uri)
  }
  if (decision === 'unavailable') {
    return res.status(404).json({ error: 'image content unavailable' })
  }

  let r = res.set('cache-control', cacheControlFor(cachePolicy))
  r = r.set('x-resize', 'original')
  for (const [name, value] of Object.entries(headers)) {
    r = r.set(name, value)
  }
  // A root <svg> with a viewBox scales cleanly from that alone, so its fixed
  // width and height only force cascading-style-sheet consumers to override
  // or strip them. Only the root element is ever rewritten — see
  // stripRootSvgDimensions.
  //
  // A response promised for a year is excluded: its contract is that one path keeps returning the
  // stored bytes, and rewriting the markup would change what the path returns. No vector row is
  // served that way now (see `directRoutePolicy`), so this guard is a safeguard for a policy
  // passed in by a future route.
  const rewritable = SVG_EXTS.has(img.ext) && cachePolicy !== 'content-addressed'
  // `classifyImageServe` answered 'serve' only because there are bytes.
  const content = rewritable ? stripRootSvgDimensions(img.content!) : img.content
  setImageSecurityHeaders(r)
  r.contentType(servableExt(img.ext)).send(content)
}
