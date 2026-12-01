/**
 * @module list/handlers
 * Express routes for token list endpoints: merged, by-provider, by-chain.
 *
 * `/list/merged/default` — tokens across all providers for one chain (chainId required).
 * `/list/{provider}/{key}` — single provider list in its native order.
 * `/list/tokensByChain/{chainId}` — all tokens for a chain, ordered by provider ranking.
 *
 * Both chain-scoped endpoints read through `getTokensByChainRanked`, which returns one
 * row per token in ranking order; tokensByChain adds a separate lightweight query for
 * the providerKey/listKey `sources` field.
 *
 * Both also cache their assembled body through `./response-cache`. They are the same
 * query over the same rows, and merged is the larger of the two — it keeps tokens
 * without a logo, where tokensByChain drops them — so leaving it uncached meant the
 * heavier endpoint was the one paying full price on every request: sixteen to
 * twenty-two seconds against roughly one.
 */
import createError from 'http-errors'
import * as db from '../../db'
import type * as viem from 'viem'
import type { RequestHandler } from 'express'
import * as utils from './utils'
import { parseLogoAddresses, type LogoAddressMode } from './logo-addresses'
import {
  COMPACT_FIELDS,
  parseCompactFields,
  parseTokensFormat,
  toCompactBody,
  type CompactField,
  type DefaultBody,
  type TokensFormat,
} from './compact'
import _ from 'lodash'
import config from '../../../config'
import { bumpSubscriberCount } from '../../collect/user-submissions'
import { failureLog } from '@gibs/utils'
import { getDrizzle } from '../../db/drizzle'
import { eq, and, or, inArray, sql as dsql } from 'drizzle-orm'
import * as s from '../../db/schema'
import { getDefaultListOrderId } from '../../db/sync-order'
// From the leaf rather than through `db`, so a caller that mocks the whole data layer
// still clamps against the real cap instead of whatever the mock guessed.
import { SEARCH_CANDIDATE_CAP } from '../../db/search'
import {
  toCAIP2,
  fromCAIP2,
  isValidChainId,
  isBareNumeric,
  resolveChainIdAgainstStored,
  chainIdFilterMatch,
} from '../../chain-id'
import { log, timerLog } from '../../logger'
import { authorizedRefresh, REFRESH_CACHE_CONTROL } from '../cache-refresh'
import {
  buildAndCache,
  cacheRowAge,
  FRESH_TTL_MS,
  listCacheControl,
  namespacedCacheKey,
  serveCachedJson,
  writeCachedResponse,
} from './response-cache'

export { cacheRowAge }

/**
 * Fold a value that may arrive more than once into a stable, order-independent key
 * fragment, so `?decimals=6&decimals=18` and `?decimals=18&decimals=6` name one cached
 * body, not two. Absent values collapse to the empty string.
 *
 * It takes a set as readily as an array because the parsed extensions arrive as one and
 * are subject to the same rule. Both used to be folded separately, a line apart, which
 * is two chances to disagree about a rule there is only one of.
 */
const stableKeyFragment = (value: unknown): string => {
  const values = Array.isArray(value) ? value : value instanceof Set ? [...value] : value == null ? [] : [value]
  return values
    .map((entry) => `${entry}`)
    .sort()
    .join(',')
}

/**
 * Cache key for a merged list response.
 *
 * Everything that changes the body has to appear here, and nothing else may. The
 * order is keyed by its resolved id rather than the `:order` path segment, so that
 * re-syncing the default order produces new keys and the old bodies age out on their
 * own instead of being served under a ranking that no longer exists.
 *
 * `chainId` is the resolved identifier, not the raw query value: `?chainId=369` and
 * `?chainId=eip155-369` name the same chain and must not each get their own copy of a
 * twelve-megabyte body. Extensions and decimals are sorted for the same reason —
 * `bridgeInfo,headerUri` and `headerUri,bridgeInfo` are one response, not two.
 */
export const mergedCacheKey = ({
  orderId,
  chainId,
  extensions,
  decimals,
}: {
  orderId: string
  chainId: string
  extensions: Set<string>
  decimals?: unknown
}) => {
  return namespacedCacheKey(
    `merged:${orderId}:${chainId}:${stableKeyFragment(extensions)}:${stableKeyFragment(decimals)}`,
  )
}

/**
 * Cache key for a single provider (or versioned) list response.
 *
 * Keyed by the request's own coordinates — provider key, list key, and version — rather
 * than by the resolved `listId`. Deriving the id means `getLists`, whose join over every
 * `list_token` row is the expensive part of the request (seconds on a large list): keying
 * on it would force that query on every hit and defeat the cache. These coordinates are
 * known from the path before any query runs, so a warm request does no database work
 * beyond the single cache read. A `version` of `''` is the providerKeyed "latest" case,
 * which a new publish supersedes via the six-hour fresh window rather than a new key.
 *
 * Extensions and the optional chainId/decimals filters are folded in exactly as
 * `mergedCacheKey` does: sorted, so argument order never forks the cache. The same
 * junk-key exposure `merged` carries applies here — an unrecognized extension or filter
 * value still mints a distinct key even when it does not change the body — bounded by the
 * twenty-four-hour row expiry, the content delivery network in front, and the admin-gated
 * refresh, and left identical to `merged` on purpose.
 */
export const listCacheKey = ({
  providerKey,
  listKey,
  version,
  logoAddresses = 'gib',
  extensions,
  chainId,
  decimals,
}: {
  providerKey: string
  listKey?: string
  version?: string
  /** `ipfs` serves a different body from the default, so it gets its own key prefix. */
  logoAddresses?: LogoAddressMode
  extensions: Set<string>
  chainId?: unknown
  decimals?: unknown
}) => {
  const prefix = logoAddresses === 'ipfs' ? 'list-ipfs' : 'list'
  return namespacedCacheKey(
    `${prefix}:${providerKey}:${listKey ?? ''}:${version ?? ''}:${stableKeyFragment(extensions)}:${stableKeyFragment(chainId)}:${stableKeyFragment(decimals)}`,
  )
}

/**
 * Assemble the merged list body for one chain. Shared by the request handler and the
 * cache warmer so a warmed row is byte-identical to a request-built one — if these
 * ever diverged, the warmer would fill the cache with bodies no request could read.
 */
const buildMergedResponse = async ({
  chainId,
  orderId,
  extensions,
  filters,
}: {
  chainId: string
  orderId: string
  extensions: Set<string>
  filters: ReturnType<typeof utils.tokenFilters>
}) => {
  const tokens =
    chainId === 'asset-0'
      ? []
      : await db.getTokensByChainRanked(chainId, orderId as never, {
          bridgeInfo: extensions.has('bridgeInfo'),
          headerUri: extensions.has('headerUri'),
        })
  const entries = utils.normalizeTokens(tokens as any, filters, extensions)
  // minimalList stamps `timestamp` with the current time, so a cached body reports
  // when it was assembled rather than when it was served. That is the more useful
  // of the two — it is the age of the data, which is what a consumer of a token
  // list is actually asking about.
  return JSON.stringify(utils.minimalList(entries))
}

/**
 * Narrow a cached merged body to the entries that pass the request filters.
 *
 * The filters are written against database rows, whose `chainId` is the stored
 * identifier. A served entry carries that identifier as `chainIdentifier` and a bare
 * number as `chainId`, so the identifier is put back before the filters run.
 *
 * The body keeps its own `timestamp`. That is when the data was assembled, which is
 * still true of every entry this keeps.
 */
const filterMergedBody = (body: string, filters: ReturnType<typeof utils.tokenFilters>): string => {
  const list = JSON.parse(body) as { tokens: (Record<string, unknown> & { chainIdentifier: string })[] }
  const tokens = list.tokens.filter((entry) =>
    filters.every((filter) => filter({ ...entry, chainId: entry.chainIdentifier } as never)),
  )
  return JSON.stringify({ ...list, tokens })
}

/**
 * Build a filtered merged body from the chain's cached canonical body, or from the
 * database when no canonical body is cached.
 *
 * A filtered request has its own cache key, and the warmer fills only the canonical
 * one. So the first filtered request for each chain and filter value ran the whole
 * ranked query and kept a fraction of it: thirty-one seconds on production for
 * Ethereum at `decimals=6`, against under one second for the warm canonical body.
 * That key expires daily, so a lightly used filter paid the full cost almost every
 * time it was requested.
 *
 * Filtering the finished list gives the same answer as filtering the rows. That holds
 * because each group normalizeTokens folds into one entry is one token row: production
 * on 2026-10-12 had no chain and address with more than one token row. If that ever
 * changes, rows of one address could disagree on decimals, and the row filter could
 * then pick a different winner than this filter keeps.
 *
 * Only a request without extensions may use this. The canonical body is built without
 * them, so it has nothing to give a request that asks for them.
 */
const buildFilteredMergedResponse = async ({
  canonicalCacheKey,
  filters,
  buildFromDatabase,
}: {
  canonicalCacheKey: string
  filters: ReturnType<typeof utils.tokenFilters>
  buildFromDatabase: () => Promise<string>
}): Promise<string> => {
  const canonical = await db.getCachedRequest(canonicalCacheKey)
  if (!canonical) return buildFromDatabase()
  return filterMergedBody(canonical.value, filters)
}

/**
 * Pre-warm the merged cache for the top N chains by token count.
 *
 * `/list/merged/:order` is the heavier of the two chain-scoped endpoints — it keeps
 * tokens without a logo where tokensByChain drops them — but only tokensByChain was
 * being warmed, so merged was the one endpoint whose cold build a real user could
 * still land on. Startup used to delete every cached row, which meant each deploy left
 * merged cold until someone happened to request it and waited out the full build; rows
 * now survive a restart, so this runs to refresh them rather than to rebuild from
 * nothing.
 *
 * Warms the canonical shape only: default order, no extensions, no filters. That is
 * the key an unqualified `?chainId=` request produces, and warming the filtered
 * variants would multiply the work by a key space nobody is asking for.
 */
export const warmMergedCache = async (
  stats: { chainId: string; count: number }[],
  topN = WARM_CHAIN_COUNT,
): Promise<void> => {
  const orderId = getDefaultListOrderId()
  if (!orderId) return
  const extensions = new Set<string>()
  const filters = utils.tokenFilters({})
  for (const { chainId: rawChainId } of stats.slice(0, topN)) {
    try {
      const chainId = toCAIP2(rawChainId)
      const cacheKey = mergedCacheKey({ orderId, chainId, extensions, decimals: undefined })
      const existing = await db.getCachedRequest(cacheKey)
      if (existing && cacheRowAge(existing) < WARM_STALE_MS) continue
      await buildAndCache(cacheKey, () => buildMergedResponse({ chainId, orderId, extensions, filters }))
    } catch {
      // best-effort, exactly as the tokensByChain warmer treats it — a chain that
      // cannot be built must not take down startup or the periodic tick.
    }
  }
}

export const merged: RequestHandler = async (req, res, next) => {
  const rawChainId = req.query.chainId as string | undefined
  // Without a chain filter the dense_rank CTE materializes every chain's
  // list_token rows and cannot complete inside production timeouts (~60s, then
  // 500) — requiring the parameter is the honest contract.
  if (!rawChainId) {
    return next(createError.BadRequest('chainId query parameter is required'))
  }
  // Same reasoning as tokensByChain, and more so — this is the heavier of the two
  // endpoints. An open refresh parameter would let anyone force the full per-chain
  // ranked query on every request, which is a denial of service lever. Reject it
  // rather than quietly downgrading to a cached read, so an operator who thinks they
  // verified against fresh data is never wrong about that.
  const refreshAuthorized = authorizedRefresh(req)
  const extensions = utils.parseExtensions(req.query.extensions)
  const orderId = await db.getListOrderId(req.params.order)
  if (!orderId) {
    return next(createError.NotFound('order id missing'))
  }
  // Same namespace resolution as tokensByChain — a bare number must not be assumed
  // to be eip155, or non-EVM chains silently return an empty list.
  const storedCandidates = isBareNumeric(rawChainId) ? await db.getChainIdsByReference(rawChainId) : []
  const resolution = resolveChainIdAgainstStored(rawChainId, storedCandidates)
  if (resolution.status === 'ambiguous') {
    return next(
      createError.BadRequest(
        `ambiguous chainId "${rawChainId}" — it exists in several namespaces (${resolution.candidates.join(', ')}); request one explicitly`,
      ),
    )
  }
  // Same ranked query tokensByChain uses. This endpoint previously went through
  // applyOrder's dense_rank window, which materializes every list_token row for the
  // chain and sorts them globally — the exact query that was replaced there for being
  // too slow on large chains. It never stopped being too slow here: Ethereum, Binance
  // Smart Chain and every other chain of that size returned a 500 at the sixty-second
  // ceiling, and only PulseChain answered at all. The handler already documented this
  // failure a few lines above but guarded only the case where no chain was named.
  //
  // Selection is equivalent — one row per token, best-ranked list wins — with two
  // deliberate differences carried over from the newer query: rows come back in
  // provider-ranking order rather than unordered, and a list entry whose image
  // actually resolves is preferred over one whose does not. normalizeTokens is
  // already written against that second rule; its "first usable image" pick names
  // this query as its counterpart.
  //
  // asset-0 is the internal bookkeeping sentinel, excluded by the where clause this
  // replaces. Keep answering an empty list for it rather than serving sentinel rows.
  //
  // The extension flags are passed through because this endpoint used to accept
  // `?extensions=` and quietly answer without them: the query behind it joined
  // neither the bridge tables nor header_link, so every token came back with the
  // columns normalizeTokens reads for extensions simply absent. Against production
  // that was nothing with extensions on /list/merged against 1290 on a provider list.
  const filters = utils.tokenFilters(req.query)
  const chainId = resolution.chainId
  const buildFromDatabase = () => buildMergedResponse({ chainId, orderId, extensions, filters })
  // An authorized refresh must reach the database. Deriving from the canonical body
  // would rewrite this row from a copy that the refresh exists to replace.
  const derivable = req.query.decimals !== undefined && extensions.size === 0 && !refreshAuthorized
  const canonicalCacheKey = mergedCacheKey({ orderId, chainId, extensions, decimals: undefined })

  await serveCachedJson(res, {
    cacheKey: mergedCacheKey({ orderId, chainId, extensions, decimals: req.query.decimals }),
    build: derivable
      ? () => buildFilteredMergedResponse({ canonicalCacheKey, filters, buildFromDatabase })
      : buildFromDatabase,
    cacheControl: listCacheControl,
    bypassCache: refreshAuthorized,
    bypassCacheControl: REFRESH_CACHE_CONTROL,
  })
}

/**
 * Shortest accepted search term.
 *
 * One character is rejected for two reasons. It cannot use the trigram indexes — a
 * trigram is three characters, so a one or two character pattern degrades to a scan of
 * the whole token table — and it selects such a large fraction of the table that the
 * answer is not a search result, it is a sample. Two is accepted because it is a real
 * query for a short symbol and the scan it forces is bounded by the candidate cap.
 */
const MIN_SEARCH_LENGTH = 2

/**
 * Longest accepted search term.
 *
 * Nothing in the token table is close to this long, so it costs no real query anything.
 * It is here because the term is part of the cache key: without a ceiling, a caller can
 * mint unbounded `cache_request` rows by varying a parameter that changes nothing about
 * the answer. The twenty-four hour row expiry and `purgeExpiredCache` bound the damage
 * either way, but the cheapest place to stop it is the boundary.
 */
const MAX_SEARCH_LENGTH = 64

/** Tokens returned when the caller does not say. Enough to scroll, small enough to send. */
const DEFAULT_SEARCH_LIMIT = 100

/**
 * Cache key for a search response.
 *
 * The term is lowercased, which is not a normalization to be nice about — it is what the
 * query actually does. Every predicate behind this endpoint is case-insensitive: `ILIKE`
 * by definition, `provided_id` because it is `citext`, and the exact-symbol tier because
 * it compares `lower()` on both sides. "USDC" and "usdc" therefore name one body, and
 * keying on the raw term would have stored it once per spelling.
 *
 * The term is percent-encoded because `:` is the key's own separator. Unencoded, a search
 * for `a:b` with no chain filter and a search for `a` on chain `b` would produce the same
 * key and be served each other's results.
 */
export const searchCacheKey = ({
  orderId,
  query,
  chainId,
  limit,
}: {
  orderId: string
  query: string
  chainId?: string
  limit: number
}) => namespacedCacheKey(`search:${orderId}:${encodeURIComponent(query.toLowerCase())}:${chainId ?? ''}:${limit}`)

/**
 * Assemble the search response body.
 *
 * Asks the query for one token more than the caller wanted, purely to answer whether
 * there are more. A second `COUNT(*)` would be an honest total but doubles the work of
 * every search to report a number the interface uses only to decide whether to say "and
 * more" — and the count would be a lie anyway the moment it exceeded the candidate cap.
 * One extra row answers the question that is actually being asked.
 */
const buildSearchResponse = async ({
  query,
  orderId,
  chainId,
  limit,
}: {
  query: string
  orderId: viem.Hex
  chainId?: string
  limit: number
}) => {
  const rows = await db.searchTokens(query, orderId, { limit: limit + 1, chainId })
  const entries = utils.normalizeTokens(rows as never)
  const truncated = entries.length > limit
  return JSON.stringify({
    query,
    // Stated only when the search was scoped, so the response says what it searched
    // rather than leaving the caller to remember what it asked for.
    ...(chainId ? { chainIdentifier: chainId } : {}),
    // No `total`. The candidate cap means this endpoint genuinely does not know how many
    // tokens match, and a field that reported the returned count under a name meaning
    // "how many exist" is the kind of number people build pagination on.
    truncated,
    tokens: truncated ? entries.slice(0, limit) : entries,
  })
}

/**
 * GET /list/search?q=…
 *
 * Substring search over every token on every chain, ranked by how closely the term
 * matches and then by provider ranking.
 *
 * This endpoint exists because the interface was doing it by fan-out: one request per
 * provider list, all 1,193 of them downloaded in full and filtered in the browser, to
 * answer one query. Everything here — the tiers, the candidate cap, the trigram indexes
 * in migration 0016 — is in service of replacing that with a single request.
 *
 * Deliberately narrower than the list endpoints. There is no `?extensions=`, because a
 * search result is something to pick from, not something to consume bridge metadata off.
 * There is no `?decimals=`, because that filter runs in JavaScript over rows the database
 * has already cut to the candidate cap, so it would quietly return fewer results than
 * match rather than the right ones. `?chainId=` is supported because it pushes down into
 * the query itself and narrows the search rather than the results.
 *
 * The ranking is the default order, not a `:order` path segment: search asks "which token
 * did you mean", and the answer should not change with the caller's choice of ranking.
 * Before the startup sync resolves an order id, every list ranks equally and results fall
 * back to version and key ordering — degraded, still correct, and self-correcting once
 * the sync lands, since the order id is part of the cache key.
 */
export const search: RequestHandler = async (req, res, next) => {
  const raw = req.query.q
  if (typeof raw !== 'string' || !raw.trim()) {
    return next(createError.BadRequest('q query parameter is required'))
  }
  const query = raw.trim()
  if (query.length < MIN_SEARCH_LENGTH) {
    return next(createError.BadRequest(`q must be at least ${MIN_SEARCH_LENGTH} characters`))
  }
  if (query.length > MAX_SEARCH_LENGTH) {
    return next(createError.BadRequest(`q must be at most ${MAX_SEARCH_LENGTH} characters`))
  }
  // Same gate the chain-scoped endpoints use. This query is cheaper than theirs but far
  // from free, and an open refresh parameter would let anyone force it on every request.
  const refreshAuthorized = authorizedRefresh(req)
  const limit = utils.parseTokenLimit(req.query.limit, {
    fallback: DEFAULT_SEARCH_LIMIT,
    max: SEARCH_CANDIDATE_CAP,
  })

  // Optional, and resolved exactly as merged and tokensByChain resolve it — a bare number
  // names no namespace, so it has to be matched against the identifiers that hold rows
  // rather than assumed to be eip155.
  let chainId: string | undefined
  if (req.query.chainId != null && `${req.query.chainId}` !== '') {
    const rawChainId = `${req.query.chainId}`
    const storedCandidates = isBareNumeric(rawChainId) ? await db.getChainIdsByReference(rawChainId) : []
    const resolution = resolveChainIdAgainstStored(rawChainId, storedCandidates)
    if (resolution.status === 'ambiguous') {
      return next(
        createError.BadRequest(
          `ambiguous chainId "${rawChainId}" — it exists in several namespaces (${resolution.candidates.join(', ')}); request one explicitly`,
        ),
      )
    }
    chainId = resolution.chainId
  }

  const orderId = (getDefaultListOrderId() ?? '0x') as viem.Hex
  await serveCachedJson(res, {
    cacheKey: searchCacheKey({ orderId, query, chainId, limit }),
    build: () => buildSearchResponse({ query, orderId, chainId, limit }),
    cacheControl: listCacheControl,
    bypassCache: refreshAuthorized,
    bypassCacheControl: REFRESH_CACHE_CONTROL,
  })
}

export const versioned: RequestHandler = async (req, res) => {
  const refreshAuthorized = authorizedRefresh(req)
  const extensions = utils.parseExtensions(req.query.extensions)
  const filters = utils.tokenFilters(req.query)
  // An unknown logoAddresses value is refused before the cache is read, so a bad request never hits a cached body.
  const logoAddresses = parseLogoAddresses(req.query.logoAddresses)
  // Resolving the version and assembling its tokens is the request's real cost, so both
  // run only inside build — a cache hit never reaches them. The version-not-found 404
  // therefore surfaces as a throw from build, which nextOnError turns into next(error).
  const build = async () => {
    const [major, minor, patch] = (req.params.version || '').split('.')
    const allLists = await db.getLists(req.params.providerKey, req.params.listKey)
    const match = allLists.find(
      (row) => String(row.major) === major && String(row.minor) === minor && String(row.patch) === patch,
    )
    if (!match) {
      throw createError.NotFound('versioned list missing')
    }
    return JSON.stringify(await utils.buildListPayload(match, filters, extensions, { logoAddresses }))
  }
  await serveCachedJson(res, {
    cacheKey: listCacheKey({
      providerKey: req.params.providerKey,
      listKey: req.params.listKey,
      version: req.params.version,
      logoAddresses,
      extensions,
      chainId: req.query.chainId,
      decimals: req.query.decimals,
    }),
    build,
    cacheControl: listCacheControl,
    bypassCache: refreshAuthorized,
    bypassCacheControl: REFRESH_CACHE_CONTROL,
  })
}

/**
 * How many provider lists the warmer covers.
 *
 * There are 1193 of them and warming all of them would cost far more than it saves —
 * most are small enough that a cold build is already under half a second. Twenty covers
 * the expensive tail, where coingecko/ethereum alone is 3.38s cold.
 */
const WARM_PROVIDER_LIST_COUNT = 20

/**
 * Pre-warm the provider-list cache for the largest lists.
 *
 * These were the one cached endpoint nobody warmed. Every list response was built by
 * whichever user asked for it first, and because startup deleted the whole cache, that
 * happened again after every deploy.
 *
 * Warms the canonical shape only — no extensions, no chain or decimals filter — which is
 * the key a bare `/list/:providerKey/:listKey` produces. Warming filtered variants would
 * multiply the work across a key space nobody has asked for.
 *
 * The build below has to stay identical to the one in `providerKeyed`, including the
 * missing-list throw: a warmed body that differs from a request-built one is worse than
 * no warm at all, because it is served in preference to the real thing.
 */
export const warmProviderListCache = async (topN = WARM_PROVIDER_LIST_COUNT): Promise<void> => {
  const extensions = new Set<string>()
  const filters = utils.tokenFilters({})
  let lists: { providerKey: string; listKey: string }[]
  try {
    lists = await db.getLargestLists(topN)
  } catch {
    return
  }
  for (const { providerKey, listKey } of lists) {
    try {
      const cacheKey = listCacheKey({ providerKey, listKey, extensions, chainId: undefined, decimals: undefined })
      const existing = await db.getCachedRequest(cacheKey)
      if (existing && cacheRowAge(existing) < WARM_STALE_MS) continue
      await buildAndCache(cacheKey, async () => {
        const rows = await db.getLists(providerKey, listKey)
        const list = rows[0]
        if (!list) {
          throw createError.NotFound(JSON.stringify({ providerKey, listKey }))
        }
        return JSON.stringify(await utils.buildListPayload(list, filters, extensions))
      })
    } catch {
      // best-effort, as with the chain warmers — one unbuildable list must not stop the
      // rest or take down startup.
    }
  }
}

export const providerKeyed: RequestHandler = async (req, res) => {
  const refreshAuthorized = authorizedRefresh(req)
  const providerKey = req.params.providerKey
  const listKey = req.params.listKey
  // Bump on every request, cache hit or miss — it counts subscribers, not rebuilds, so
  // it runs here rather than inside the (cache-skipping) build. The update matches zero
  // rows for a provider that does not exist, so bumping before that is known is harmless.
  if (providerKey.startsWith('user-')) {
    bumpSubscriberCount(providerKey).catch((e: Error) => failureLog('bump failed: %s', e.message))
  }
  const extensions = utils.parseExtensions(req.query.extensions)
  const filters = utils.tokenFilters(req.query)
  // An unknown logoAddresses value is refused before the cache is read, so a bad request never hits a cached body.
  const logoAddresses = parseLogoAddresses(req.query.logoAddresses)
  // Resolving the list and assembling its tokens is the request's real cost, so both run
  // only inside build; a cache hit never reaches them. The list-not-found 404 surfaces as
  // a throw, which nextOnError forwards.
  const build = async () => {
    const rows = await db.getLists(providerKey, listKey)
    const list = rows[0]
    if (!list) {
      throw createError.NotFound(JSON.stringify({ providerKey, listKey }))
    }
    return JSON.stringify(await utils.buildListPayload(list, filters, extensions, { logoAddresses }))
  }
  await serveCachedJson(res, {
    cacheKey: listCacheKey({
      providerKey,
      listKey,
      logoAddresses,
      extensions,
      chainId: req.query.chainId,
      decimals: req.query.decimals,
    }),
    build,
    cacheControl: listCacheControl,
    bypassCache: refreshAuthorized,
    bypassCacheControl: REFRESH_CACHE_CONTROL,
  })
}

const getFilteredLists = async (filter: Record<string, unknown>) => {
  const drizzle = getDrizzle()
  let q = drizzle
    .select({
      key: s.list.key,
      name: s.list.name,
      description: s.list.description,
      default: s.list.default,
      providerKey: s.provider.key,
      chainId: s.network.chainId,
      chainType: s.network.type,
      major: s.list.major,
      minor: s.list.minor,
      patch: s.list.patch,
    })
    .from(s.list)
    .leftJoin(s.provider, eq(s.provider.providerId, s.list.providerId))
    .leftJoin(s.network, eq(s.network.networkId, s.list.networkId))
    .$dynamic()

  // Build WHERE conditions from the filter object
  const conditions: ReturnType<typeof eq>[] = []
  // Map of known filter keys to their Drizzle column references
  const columnMap: Record<string, any> = {
    key: s.list.key,
    name: s.list.name,
    default: s.list.default,
    provider_key: s.provider.key,
    chain_id: s.network.chainId,
    chain_type: s.network.type,
    major: s.list.major,
    minor: s.list.minor,
    patch: s.list.patch,
  }
  for (const [k, v] of Object.entries(filter)) {
    const col = columnMap[k]
    if (!col) continue
    // A bare chain number names no namespace, so match it against the stored id's
    // reference — ?chain_id=501 must reach solana-501, not just eip155-501. An
    // explicit id keeps exact equality, since it is an assertion about namespace.
    if (k === 'chain_id') {
      const values = (_.isArray(v) ? v : [v]) as string[]
      // OR across values, matching the inArray semantics this replaced — several
      // chain ids mean "any of these", never "all of them at once".
      const matches = values.map((value) => {
        const match = chainIdFilterMatch(value)
        return match.kind === 'reference'
          ? dsql`split_part(${col}, '-', 2) = ${match.reference}`
          : eq(col, match.chainId)
      })
      conditions.push(or(...matches) as ReturnType<typeof eq>)
      continue
    }
    if (_.isArray(v)) {
      conditions.push(inArray(col, v as string[]))
    } else {
      conditions.push(eq(col, v as string))
    }
  }
  if (conditions.length) {
    q = q.where(and(...conditions))
  }
  return q
}

export const all: RequestHandler = async (req, res) => {
  // Validate at the boundary — unvalidated values against typed columns
  // (boolean `default`, integer versions) surface as Postgres errors (500).
  const filters = utils.parseListFilters(req.query as Record<string, unknown>)
  res.set('cache-control', `public, max-age=${config.cacheSeconds}`)
  res.json(await getFilteredLists(filters))
}

/**
 * GET /list/tokens/:chainId
 * Returns all deduplicated tokens for a chain in a single response.
 * Server-side merge eliminates the need for N individual list fetches.
 * Supports ?limit=N (default 50000, max 100000) ?format=compact, and ?fields= to select compact columns.
 */
/**
 * Age at which the periodic warmer rebuilds a row, deliberately equal to the freshness
 * window rather than a separate number.
 *
 * It was twelve hours against a six-hour freshness window, which meant a warmed row
 * spent between six and eighteen hours being served stale-while-revalidate: correct, but
 * every user in that window got yesterday's body and paid for a background rebuild the
 * warmer was supposed to have already done. Tying the two together makes the warmer's
 * job say what it means — keep the warmed rows fresh — and matches the six-hourly
 * collection cadence that produces new data in the first place.
 */
const WARM_STALE_MS = FRESH_TTL_MS

/**
 * How many chains each warmer covers.
 *
 * Five left the sixth through fourteenth chains cold, and they are not marginal: each
 * holds over three hundred tokens. Measured cold against staging, chain 137 took 4.72s,
 * 42161 3.37s, 43114 1.97s, 10 1.61s and 100 0.77s, against 0.27s to 0.37s once warm.
 * Twelve covers every chain with a meaningful token count for roughly fifteen seconds
 * more startup, and the readiness gate already tolerates far more than that.
 */
const WARM_CHAIN_COUNT = 12

const DEFAULT_TOKENS_BY_CHAIN_LIMIT = 50_000 // shared by the request handler and the cache warmer
const MAX_TOKENS_BY_CHAIN_LIMIT = 100_000

/**
 * Cache key for a tokensByChain response. The warmer and the request handler must
 * produce byte-identical keys or warmed rows are never read — build keys only here.
 *
 * Extensions are deliberately NOT part of the key: the ranked query selects no
 * bridge/header columns, so `?extensions=` never changed the output and each
 * distinct value needlessly forked the cache. The trailing colon is the legacy
 * empty-extensions slot, kept so already-warmed rows stay readable.
 */
export const tokensByChainCacheKey = (
  chainId: string,
  limit: number,
  format: TokensFormat = 'default',
  fields: readonly CompactField[] = COMPACT_FIELDS,
) => {
  if (format === 'default') return namespacedCacheKey(`tokens-by-chain:${chainId}:${limit}:`)
  // The full row keeps the original compact key; a projection appends its field list.
  const selection = fields.length === COMPACT_FIELDS.length ? '' : fields.join(',')
  return namespacedCacheKey(`tokens-by-chain-compact:${chainId}:${limit}:${selection}`)
}

/** Persist a built tokensByChain body with the standard stale-TTL expiry. */
export const writeTokensByChainCache = writeCachedResponse

/** Build the JSON response body for tokensByChain (shared by fresh + revalidation paths).
 *
 * Uses getTokensByChainRanked() — DISTINCT ON over a flat join with pre-aggregated
 * list rankings — to return one row per token (best-ranked provider wins). This
 * replaces the prior dense_rank() CTE which materialized all list_token rows for the
 * chain and sorted them globally — too slow for large chains like Ethereum mainnet.
 *
 * A separate lightweight selectDistinct query fetches all providerKey/listKey memberships
 * for the sources field.
 */
const buildTokensByChainResponse = async (chainId: string, limit: number) => {
  const defaultOrderId = getDefaultListOrderId()

  const t0 = performance.now()
  const [tokens, sourcesRows] = await Promise.all([
    defaultOrderId
      ? db.getTokensByChainRanked(chainId, defaultOrderId)
      : db.getTokensUnderListId().where(eq(s.network.chainId, chainId)),
    defaultOrderId
      ? db.getTokenSourcesByChain(chainId)
      : Promise.resolve([] as Awaited<ReturnType<typeof db.getTokenSourcesByChain>>),
  ])
  timerLog(
    'tokensByChain %s: %d token rows + %d source rows in %dms',
    chainId,
    tokens.length,
    sourcesRows.length,
    Math.round(performance.now() - t0),
  )

  // Build address → sources[] map to patch onto entries after normalizeTokens.
  // normalizeTokens only sees one row per token (already deduped), so we populate
  // sources from this separate query rather than from duplicate rows.
  const sourcesMap = new Map<string, string[]>()
  for (const { providedId, providerKey, listKey } of sourcesRows) {
    // Key identically to normalizeTokens' groupBy so the sources patch matches;
    // normalizeProvidedId keeps base58 ids case-significant (a bare .toLowerCase()
    // here would miss every non-Ethereum-Virtual-Machine token's sources).
    const key = db.normalizeProvidedId(providedId)
    const source = `${providerKey}/${listKey}`
    const existing = sourcesMap.get(key)
    if (existing) {
      existing.push(source)
    } else {
      sourcesMap.set(key, [source])
    }
  }

  // getTokensByChainRanked() already orders by provider ranking — no JS sort needed.
  const allEntries = utils.normalizeTokens(tokens as any)

  // Patch full sources onto each entry (normalizeTokens would only see the winning row's source).
  for (const entry of allEntries) {
    const fullSources = sourcesMap.get(entry.address as string)
    if (fullSources) entry.sources = fullSources
  }

  // Only return tokens that have images — imageless tokens aren't useful to display
  const entries = allEntries.filter((e: (typeof allEntries)[number]) => e.logoURI)
  const limited = entries.slice(0, limit)

  return JSON.stringify({
    chainId: +fromCAIP2(chainId),
    chainIdentifier: chainId,
    total: entries.length,
    tokens: limited,
  })
}

/**
 * Build a limited tokensByChain body from the chain's cached default-limit body, or
 * from the database when that body is not cached.
 *
 * The cache key carries the limit, and the warmer fills only the default one. So the
 * first request for any other limit ran the whole ranked query and kept a few entries
 * of it: 19.4 seconds on production for `limit=50` on Ethereum, against 0.23 seconds
 * once cached.
 *
 * Slicing the finished body gives the same bytes as the database build.
 * buildTokensByChainResponse counts `total` over every entry and then keeps
 * `entries.slice(0, limit)` in ranking order, so the first `limit` tokens of a larger
 * body are exactly those tokens, and `total` does not depend on the limit.
 *
 * That holds only for a limit below the default. The default body is itself cut at the
 * default, so it has nothing to give a request that asks for more.
 */
const takeLeadingTokens = (body: DefaultBody, limit: number): DefaultBody => ({
  chainId: body.chainId,
  chainIdentifier: body.chainIdentifier,
  total: body.total,
  tokens: body.tokens.slice(0, limit),
})

const readLimitedDefaultBody = async ({
  chainId,
  limit,
}: {
  chainId: string
  limit: number
}): Promise<DefaultBody | null> => {
  const canonical = await db.getCachedRequest(tokensByChainCacheKey(chainId, DEFAULT_TOKENS_BY_CHAIN_LIMIT))
  if (!canonical) return null
  return takeLeadingTokens(JSON.parse(canonical.value) as DefaultBody, limit)
}

const buildLimitedTokensByChainResponse = async ({
  chainId,
  limit,
  buildFromDatabase,
}: {
  chainId: string
  limit: number
  buildFromDatabase: () => Promise<string>
}): Promise<string> => {
  const body = await readLimitedDefaultBody({ chainId, limit })
  return body ? JSON.stringify(body) : buildFromDatabase()
}

/**
 * Build a compact body for `format=compact`. It composes with `limit` the same way the
 * default body does: from the cached default-limit body when one exists, so a cached
 * chain costs no database query, and from the database otherwise.
 *
 * Unlike the default format, a limit equal to the default also derives from the cached
 * default body, because the compact row is a different key and cannot read itself.
 */
const buildCompactTokensByChainResponse = async ({
  chainId,
  limit,
  fields,
  derivable,
  buildFromDatabase,
}: {
  chainId: string
  limit: number
  fields: readonly CompactField[]
  derivable: boolean
  buildFromDatabase: () => Promise<string>
}): Promise<string> => {
  const cached = derivable ? await readLimitedDefaultBody({ chainId, limit }) : null
  return toCompactBody(cached ?? (JSON.parse(await buildFromDatabase()) as DefaultBody), fields)
}

export const buildAndCacheTokensByChain = (chainId: string, limit: number): Promise<string> =>
  buildAndCache(tokensByChainCacheKey(chainId, limit), () => buildTokensByChainResponse(chainId, limit))

/**
 * The compact variants the interface requests for every chain, and so the ones worth
 * warming. Keep this list in step with `useChainTokens.ts` and `compact-tokens.ts` in
 * `packages/ui/src/lib`: the first-screen slice asks for `limit=60`, the full list asks
 * for no limit, which the handler reads as the default limit. Both select the same
 * fields. A variant listed here that the interface never requests is wasted warm-up time;
 * a variant the interface requests but this list omits pays a parse of the whole default
 * body on its first request.
 */
export const WARMED_COMPACT_VARIANTS: readonly { limit: number; fields: readonly CompactField[] }[] = [
  { limit: 60, fields: ['address', 'name', 'symbol', 'decimals', 'sources'] },
  { limit: DEFAULT_TOKENS_BY_CHAIN_LIMIT, fields: ['address', 'name', 'symbol', 'decimals', 'sources'] },
]

/** True when a cache row exists and is younger than the warmer's staleness threshold. */
const isWarmRow = (row: { expiresAt: Date | string | null } | undefined | null): boolean =>
  !!row && cacheRowAge(row) < WARM_STALE_MS

/**
 * Build and cache the interface's compact variants of one chain from its default body.
 *
 * Fresh variant rows are skipped without reading the body. The default body is parsed
 * at most once, however many variants are stale. A failure in one variant is logged
 * and does not stop the others, so one bad row never costs the rest of the chain.
 *
 * @param chainId - Namespaced chain identifier.
 * @param defaultBodyJson - Serialized default-limit default-format body for the chain.
 */
const warmCompactVariants = async (chainId: string, defaultBodyJson: string): Promise<void> => {
  let parsedBody: DefaultBody | undefined
  for (const { limit, fields } of WARMED_COMPACT_VARIANTS) {
    try {
      const cacheKey = tokensByChainCacheKey(chainId, limit, 'compact', fields)
      if (isWarmRow(await db.getCachedRequest(cacheKey))) continue
      parsedBody ??= JSON.parse(defaultBodyJson) as DefaultBody
      const source = parsedBody
      await buildAndCache(cacheKey, async () => toCompactBody(takeLeadingTokens(source, limit), fields))
    } catch (err) {
      // best-effort — one failed variant must not stop the next
      log('compact warm failed for %s limit %d: %o', chainId, limit, err)
    }
  }
}

/**
 * Pre-warm the tokensByChain cache for the top N chains by token count.
 *
 * Called at startup (before /health flips to 200) and then periodically. Rebuilds
 * any top-N chain whose cache row is missing or older than WARM_STALE_MS, so the
 * cache row never ages past the stale threshold even without user traffic. It then
 * warms the compact variants the interface requests, from the default body it just
 * built or read, so the body is parsed once per chain.
 */
export const warmTokensByChainCache = async (
  stats: { chainId: string; count: number }[],
  topN = WARM_CHAIN_COUNT,
): Promise<void> => {
  const top = stats.slice(0, topN)
  for (const { chainId: rawChainId } of top) {
    try {
      const chainId = toCAIP2(rawChainId)
      const limit = DEFAULT_TOKENS_BY_CHAIN_LIMIT
      const existing = await db.getCachedRequest(tokensByChainCacheKey(chainId, limit))
      const defaultBodyJson =
        existing && isWarmRow(existing) ? existing.value : await buildAndCacheTokensByChain(chainId, limit)
      await warmCompactVariants(chainId, defaultBodyJson)
    } catch {
      // best-effort — startup must not fail if a chain is unavailable
    }
  }
}

export const tokensByChain: RequestHandler = async (req, res, next) => {
  const rawChainId = req.params.chainId
  if (!rawChainId) return next(createError.BadRequest('chainId required'))
  // This is the expensive endpoint — an unauthenticated refresh would let anyone
  // force the full per-chain ranked query on demand, which is a denial of service
  // lever. `authorizedRefresh` rejects it outright rather than downgrading to a
  // cached read.
  const refreshAuthorized = authorizedRefresh(req)
  // Stored networks only carry eip155-<number> or asset-0 — anything else can
  // never match a row, so reject it instead of answering 200 with zero tokens.
  if (!isValidChainId(rawChainId)) {
    return next(
      createError.BadRequest(
        `invalid chainId "${rawChainId}" — expected a numeric id (369) or a prefixed id (eip155-369)`,
      ),
    )
  }
  // Accept both bare numbers (369) and CAIP-2 (eip155-369) — DB stores CAIP-2.
  // A bare number carries no namespace, so resolve it against the identifiers that
  // actually hold rows rather than assuming eip155, which reached past Solana and
  // Tron and answered an empty 200. See resolveChainIdAgainstStored.
  // Only a bare number is ambiguous, so an explicit identifier costs no extra query.
  const storedCandidates = isBareNumeric(rawChainId) ? await db.getChainIdsByReference(rawChainId) : []
  const resolution = resolveChainIdAgainstStored(rawChainId, storedCandidates)
  if (resolution.status === 'ambiguous') {
    return next(
      createError.BadRequest(
        `ambiguous chainId "${rawChainId}" — it exists in several namespaces (${resolution.candidates.join(', ')}); request one explicitly`,
      ),
    )
  }
  const chainId = resolution.chainId

  const format = parseTokensFormat(req.query.format)
  const fields = parseCompactFields(req.query.fields, format)
  const limit = utils.parseTokenLimit(req.query.limit, {
    fallback: DEFAULT_TOKENS_BY_CHAIN_LIMIT,
    max: MAX_TOKENS_BY_CHAIN_LIMIT,
  })
  const buildFromDatabase = () => buildTokensByChainResponse(chainId, limit)
  // An authorized refresh must reach the database. Deriving from the default body
  // would rewrite this row from a copy that the refresh exists to replace.
  const derivable = limit < DEFAULT_TOKENS_BY_CHAIN_LIMIT && !refreshAuthorized
  const buildDefault = derivable
    ? () => buildLimitedTokensByChainResponse({ chainId, limit, buildFromDatabase })
    : buildFromDatabase
  const buildCompact = () =>
    buildCompactTokensByChainResponse({
      chainId,
      limit,
      fields,
      derivable: limit <= DEFAULT_TOKENS_BY_CHAIN_LIMIT && !refreshAuthorized,
      buildFromDatabase,
    })
  await serveCachedJson(res, {
    cacheKey: tokensByChainCacheKey(chainId, limit, format, fields),
    build: format === 'compact' ? buildCompact : buildDefault,
    cacheControl: listCacheControl,
    bypassCache: refreshAuthorized,
    bypassCacheControl: REFRESH_CACHE_CONTROL,
  })
}
