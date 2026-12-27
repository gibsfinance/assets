/**
 * @module server/list/ipfs-index
 * `GET /list/:providerKey/:listKey/ipfs`: where a list's newest pinned snapshot can be read.
 *
 * The answer names the newest snapshot that is still pinned, its `ipfs://` address, public gateway
 * addresses, and the two pinned snapshots before it. A list that has never been published to IPFS is 404.
 */
import type { RequestHandler } from 'express'
import createError from 'http-errors'
import config from '../../../config'

/** A snapshot row as the index needs it. Times are milliseconds since the epoch. */
export type ListIpfsSnapshot = {
  cid: string
  sha256: string
  publishedAtMs: number
  /** Null while the snapshot is pinned. */
  unpinnedAtMs: number | null
}

/** The body of `GET /list/:providerKey/:listKey/ipfs`. */
export type ListIpfsIndex = {
  cid: string
  sha256: string
  uri: string
  gateways: string[]
  publishedAt: string
  previous: { cid: string; publishedAt: string }[]
  /** The pinned NOTICE file that names the sources of the published logos, or null when none is pinned. */
  notice: { cid: string; uri: string } | null
}

/**
 * How many older snapshots the index lists. Snapshots are never unpinned now, so without this cap the
 * list would grow by a few entries every day.
 */
export const LISTED_PREVIOUS_SNAPSHOTS = 2

/**
 * Public gateways that serve any CID to servers and browsers, in the order a reader should try them.
 * Measured 2026-12-27 on a published list: Filebase about 0.5 s, Pinata about 5 s. ipfs.io and dweb.link
 * answer servers with 429, so they are never listed (see `RETIRED_PUBLIC_GATEWAYS` in `@gibs/utils`).
 */
export const PUBLIC_IPFS_GATEWAYS = ['https://ipfs.filebase.io/ipfs/', 'https://gateway.pinata.cloud/ipfs/'] as const

/**
 * The gateway addresses for one CID: this server's first, then the public ones.
 *
 * @param publicBaseUrl The address this server is public at, with no trailing slash.
 * @param cid The content identifier.
 * @returns The addresses, in order.
 */
export const gatewayAddressesFor = (publicBaseUrl: string, cid: string): string[] => [
  `${publicBaseUrl}/ipfs/${cid}`,
  ...PUBLIC_IPFS_GATEWAYS.map((gateway) => `${gateway}${cid}`),
]

/**
 * Builds the index from a list's snapshot rows. Pure, so the rules can be tested without a database.
 *
 * @param snapshots Every snapshot row of one list.
 * @param publicBaseUrl See {@link gatewayAddressesFor}.
 * @param notice The pinned notice's CID, or null when none is pinned.
 * @returns The index, or null when no snapshot is pinned.
 */
export const buildListIpfsIndex = (
  snapshots: readonly ListIpfsSnapshot[],
  publicBaseUrl: string,
  notice: { cid: string } | null = null,
): ListIpfsIndex | null => {
  const pinnedNewestFirst = snapshots
    .filter((row) => row.unpinnedAtMs === null)
    .sort((first, second) => second.publishedAtMs - first.publishedAtMs)
  const [newest, ...older] = pinnedNewestFirst
  if (newest === undefined) return null
  return {
    cid: newest.cid,
    sha256: newest.sha256,
    uri: `ipfs://${newest.cid}`,
    gateways: gatewayAddressesFor(publicBaseUrl, newest.cid),
    publishedAt: new Date(newest.publishedAtMs).toISOString(),
    previous: older
      .slice(0, LISTED_PREVIOUS_SNAPSHOTS)
      .map((row) => ({ cid: row.cid, publishedAt: new Date(row.publishedAtMs).toISOString() })),
    notice: notice === null ? null : { cid: notice.cid, uri: `ipfs://${notice.cid}` },
  }
}

/** What the handler reads. */
export type ListIpfsIndexOptions = {
  /** The version `/list/:p/:l` serves, or null when none is served. */
  currentList: (providerKey: string, listKey: string) => Promise<{ listId: string } | null>
  snapshotsOfList: (listId: string) => Promise<ListIpfsSnapshot[]>
  /** The pinned notice, or null when none is pinned. */
  currentNotice: () => Promise<{ cid: string } | null>
  publicBaseUrl: string
}

const resolveIndex = async (
  options: ListIpfsIndexOptions,
  providerKey: string,
  listKey: string,
): Promise<ListIpfsIndex | null> => {
  const current = await options.currentList(providerKey, listKey)
  if (current === null) return null
  return buildListIpfsIndex(
    await options.snapshotsOfList(current.listId),
    options.publicBaseUrl,
    await options.currentNotice(),
  )
}

/**
 * Builds the handler for `GET /list/:providerKey/:listKey/ipfs`.
 *
 * @param options See {@link ListIpfsIndexOptions}.
 * @returns An Express handler. A list with no pinned snapshot is a 404 that the error funnel answers.
 */
export function createListIpfsIndexHandler(options: ListIpfsIndexOptions): RequestHandler {
  return async (request, response) => {
    const providerKey = String(request.params.providerKey)
    const listKey = String(request.params.listKey)
    const index = await resolveIndex(options, providerKey, listKey)
    if (index === null) throw createError.NotFound(JSON.stringify({ providerKey, listKey }))
    response.set('cache-control', `public, max-age=${config.cacheSeconds}`).json(index)
  }
}
