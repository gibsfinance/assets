/**
 * @module list/logo-addresses
 * The `logoAddresses` option on the token list routes: where each token's logo address points.
 *
 * - `gib` (the default): every logo is the gib.show address it has always been.
 * - `ipfs`: a token whose winning image has a published copy gets `ipfs://<cid>`. Every other
 *   token keeps its gib.show address, so the option never removes a logo.
 *
 * The rewrite is pure. The digest-to-CID lookup is injected (`CidLookup`), so the publishing
 * table can replace `defaultCidLookup` without touching the list code. Until a lookup answers
 * with a CID, `ipfs` changes nothing.
 */
import createError from 'http-errors'
import { isPublishableImage } from '../../ipfs-publishable'
import { lookupPublishedImageCids } from '../../ipfs/published-image-cids'

/** Every value `logoAddresses` accepts. */
export const LOGO_ADDRESS_MODES = ['gib', 'ipfs'] as const

/** One accepted `logoAddresses` value. */
export type LogoAddressMode = (typeof LOGO_ADDRESS_MODES)[number]

/** The stored-image fields the rewrite reads from a token's winning image. */
export type LogoRow = {
  ext?: string | null
  contentSha256?: string | null
}

/** Gives a row's `ipfs://` logo address, or undefined when the row keeps its gib.show address. */
export type LogoResolver = (row: LogoRow) => string | undefined

/**
 * Maps the digests of stored files to the CIDs of their published copies. A digest absent from
 * the returned map has no published copy.
 */
export type CidLookup = (sha256s: readonly string[]) => Promise<ReadonlyMap<string, string>>

/** The lookup the routes use: the published image of each digest, read from `ipfs_published`. */
export const defaultCidLookup: CidLookup = (sha256s) => lookupPublishedImageCids(sha256s)

/** The resolver that never rewrites a logo. Used for the `gib` mode. */
export const keepGibLogos: LogoResolver = () => undefined

/**
 * Read the `logoAddresses` query value. An absent value means `gib`.
 *
 * @throws http-errors BadRequest (400) when the value is present and is not an accepted mode,
 *   including a repeated parameter.
 */
export const parseLogoAddresses = (raw: unknown): LogoAddressMode => {
  if (raw === undefined) return 'gib'
  if (raw === 'gib' || raw === 'ipfs') return raw
  throw createError.BadRequest(`logoAddresses must be one of: ${LOGO_ADDRESS_MODES.join(', ')}`)
}

/**
 * The distinct digests a list might show whose published copy could exist: rasters with a
 * stored file. Sorted, so the lookup sees the same argument for the same list.
 */
export const publishableDigests = (rows: readonly LogoRow[]): string[] => {
  const digests = rows
    .filter((row) => row.contentSha256 != null && isPublishableImage({ ext: row.ext }))
    .map((row) => row.contentSha256 as string)
  return [...new Set(digests)].sort()
}

/**
 * Ask the lookup for the published copies of a list's rasters, and return the resolver that
 * turns each winning image into its `ipfs://` address, or undefined when it has none.
 *
 * The lookup is called once per list, with every publishable digest the list holds. A row that is
 * not a publishable raster, or whose digest has no copy, is never rewritten.
 *
 * @param rows - The list's token rows, as the list query returns them.
 * @param lookupCid - The injected digest-to-CID lookup.
 */
export const ipfsLogoResolver = async (rows: readonly LogoRow[], lookupCid: CidLookup): Promise<LogoResolver> => {
  const digests = publishableDigests(rows)
  const cidBySha256 = digests.length === 0 ? new Map<string, string>() : await lookupCid(digests)
  return (row) => {
    if (row.contentSha256 == null || !isPublishableImage({ ext: row.ext })) return undefined
    const cid = cidBySha256.get(row.contentSha256)
    return cid === undefined ? undefined : `ipfs://${cid}`
  }
}
