/**
 * @module image/ipfs-notice
 * The NOTICE text that travels with the logos published to IPFS.
 *
 * Each published image is attributed through the same resolution the image routes use for
 * their `link` and `x-license` headers (`resolveAttribution` in `attribution.ts`), so the notice
 * names the same source and licence a visitor sees on gib.show. The output depends only on the
 * set of sources and their file counts, never on input order, so one input always yields the
 * same bytes and the same digest.
 *
 * This module builds the bytes. Pinning and linking them is the publisher's job.
 */
import { hashBytes } from '../../image-store/hash'
import { resolveEffectiveSource, type SourceLicense } from './attribution'

/**
 * One published image, with the same fields `attributionHeaders` reads for it. Passing them
 * through `resolveEffectiveSource` means the notice names the source and licence the image's
 * `x-license` and `x-attribution` headers name, including a list-level licence override.
 */
export type NoticeImage = {
  /** The provider key recorded on the image's list row, or null. */
  providerKey: string | null
  /** The address the image was collected from, or null. */
  uri: string | null
  /** The list_token row's precomputed effective licence, or null. */
  entryLicense?: string | null
  /** The owning list's own registered licence, or null. */
  listLicense?: string | null
  listLicenseUrl?: string | null
  listAttribution?: string | null
}

/** One source as the notice prints it. Every field is already decided; rendering only formats. */
export type NoticeSource = {
  sourceKey: string
  /** Display name, or null when the source states none. */
  name: string | null
  /** A licence identifier, or the literal `unknown` when no licence could be verified. */
  license: string
  /** Where the licence text is, or null. */
  licenseUrl: string | null
  /** The copyright line to reproduce, or null. */
  attribution: string | null
  /** The repository where the source keeps its own artwork, or null. */
  artworkUrl: string | null
  /** How many published images come from this source. */
  fileCount: number
}

/** The notice bytes and their lowercase hex sha256. */
export type IpfsNotice = {
  bytes: Buffer
  sha256: string
}

const NOT_STATED = 'not stated'

const HEADER_LINES: readonly string[] = [
  'Gib token logo notice',
  '',
  'The image files published with this notice are token and chain logos that Gib collected',
  'from the sources listed below. Gib publishes each file unchanged.',
  '',
  'Trademarks in each logo belong to their owners. Publishing a logo here does not grant',
  'any right to use a trademark.',
  '',
  'Each source states its own licence, shown under the source. A source shown with the',
  'licence "unknown" has no licence that Gib could verify. Do not assume a licence for it.',
  '',
  'Sources, in key order:',
]

/** Format one source as the notice lines beneath the header. Pure. */
const renderSource = (source: NoticeSource): string[] => [
  `- ${source.name ?? source.sourceKey} [key: ${source.sourceKey}]`,
  `    Licence: ${source.license === 'unknown' ? 'unknown (no licence could be verified; do not assume one)' : source.license}`,
  `    Licence text: ${source.licenseUrl ?? NOT_STATED}`,
  `    Copyright: ${source.attribution ?? NOT_STATED}`,
  `    Artwork repository: ${source.artworkUrl ?? 'none (this source hosts no artwork of its own)'}`,
  `    Files from this source: ${source.fileCount}`,
  '',
]

/**
 * Render the notice text for a set of sources. Pure: the sources are printed in the order given,
 * so the caller sorts them. Each line ends with a line feed, and the text ends with one.
 *
 * @param sources - Sources in the order they should print, already sorted by `sourceKey`.
 */
export const renderIpfsNotice = (sources: readonly NoticeSource[]): string =>
  [...HEADER_LINES, '', ...sources.flatMap(renderSource)].join('\n').concat('\n')

const sourceFromLicense = (license: SourceLicense, fileCount: number): NoticeSource => ({
  sourceKey: license.sourceKey,
  name: license.name,
  license: license.license,
  licenseUrl: license.licenseUrl,
  attribution: license.attribution,
  artworkUrl: license.ownArtwork ? `https://github.com/${license.ownArtwork.owner}/${license.ownArtwork.repo}` : null,
  fileCount,
})

/**
 * Count the published images per source. Keyed by the resolved source key, so two images from
 * one source add to one entry.
 */
const countImagesBySource = (
  images: readonly NoticeImage[],
): Map<string, { license: SourceLicense; fileCount: number }> =>
  images.reduce((counts, image) => {
    const license = resolveEffectiveSource(image)
    const fileCount = (counts.get(license.sourceKey)?.fileCount ?? 0) + 1
    counts.set(license.sourceKey, { license, fileCount })
    return counts
  }, new Map<string, { license: SourceLicense; fileCount: number }>())

/** Ascending by source key. Keys are unique within one notice, so the tie case never arises. */
const bySourceKey = (a: NoticeSource, b: NoticeSource): number => (a.sourceKey < b.sourceKey ? -1 : 1)

/**
 * Build the NOTICE file for a set of published images. Deterministic: the same images, in any
 * order, give the same bytes and the same sha256.
 *
 * @param images - One entry per published image. An empty list gives a notice with no sources.
 */
export const buildIpfsNotice = (images: readonly NoticeImage[]): IpfsNotice => {
  const sources = [...countImagesBySource(images).values()]
    .map(({ license, fileCount }) => sourceFromLicense(license, fileCount))
    .sort(bySourceKey)
  const bytes = Buffer.from(renderIpfsNotice(sources), 'utf8')
  return { bytes, sha256: hashBytes(bytes) }
}
