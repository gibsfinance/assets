import { detectImageExt } from '../image-format'
import { isPlaceholderImage } from '../image-placeholders'
import { sanitizeImage } from '../sanitize'

/**
 * How long a checked chain icon stands before a collection pass asks DexScreener for it again.
 * DexScreener limits its requests tightly, so each chain is checked at most once a day,
 * whatever the collection interval.
 */
export const DEXSCREENER_CHAIN_ICON_RECHECK_MS = 24 * 60 * 60 * 1000

/**
 * The address DexScreener serves a chain's icon from.
 *
 * @param chainKey A key of `chainIdToChain`, the same slug DexScreener's API returns as `chainId`.
 */
export const dexscreenerChainIconUrl = (chainKey: string): string =>
  `https://dd.dexscreener.com/ds-data/chains/${encodeURIComponent(chainKey)}.png`

/** The `cache_request` key that records when a chain's icon was last checked. */
export const dexscreenerChainIconCacheKey = (chainKey: string): string => `dexscreener-chain-icon-${chainKey}`

/**
 * What a downloaded chain icon turned out to be.
 * - `image`: real artwork, cleaned and ready to store.
 * - `placeholder`: DexScreener's generic "no artwork" graphic, served with HTTP 200.
 * - `unusable`: not an image, or one that could not be cleaned.
 */
export type ChainIconReading = { kind: 'image'; image: Buffer } | { kind: 'placeholder' } | { kind: 'unusable' }

/**
 * Reads the bytes DexScreener answered with for a chain icon.
 *
 * The placeholder fingerprints are taken over sanitized bytes, so the download is cleaned
 * before it is compared. The download is not compared as it arrived.
 *
 * @param download The response body, as fetched.
 */
export const readChainIcon = async (download: Buffer): Promise<ChainIconReading> => {
  const ext = await detectImageExt(download)
  if (!ext) return { kind: 'unusable' }
  const image = await sanitizeImage(download, ext).catch(() => null)
  if (!image) return { kind: 'unusable' }
  if (isPlaceholderImage(image)) return { kind: 'placeholder' }
  return { kind: 'image', image }
}
