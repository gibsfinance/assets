/**
 * @module db/ipfs-eligible-images
 * The stored rasters that may be published to IPFS, one page at a time.
 *
 * A row is eligible when its bytes sit in the image store (`content_sha256` set, `byte_size`
 * above zero) and its extension is a publishable raster (`ipfs-publishable.ts`). Several rows
 * can share one file, so the page holds one row per `content_sha256`, in sha256 order. The
 * cursor is the last sha256 of a full page; pass it back as `after` to read the next page.
 */
import { and, asc, gt, inArray, isNotNull } from 'drizzle-orm'
import { getDrizzle } from './drizzle'
import * as s from './schema'
import { PUBLISHABLE_RASTER_CONTENT_TYPES, PUBLISHABLE_RASTER_EXTS } from '../ipfs-publishable'

/** One stored file that may be published. */
export type IpfsEligibleImage = {
  /** Lowercase hex sha256 of the stored bytes; the file's name in the image store. */
  sha256: string
  /** Length of the stored bytes, always above zero. */
  byteSize: number
  /** The extension the file was stored under, a publishable raster such as `.png`. */
  ext: string
  /** The media type that extension is served as. */
  contentType: string
}

/** One page of eligible files. `nextCursor` is null when this is the last page. */
export type IpfsEligiblePage = {
  images: IpfsEligibleImage[]
  nextCursor: string | null
}

/**
 * Read one page of publishable stored rasters, distinct by sha256, in sha256 order.
 *
 * @param input.after - The sha256 a previous page ended on, or null for the first page. Exclusive.
 * @param input.pageSize - Most files to return. Must be a whole number of at least one.
 * @throws RangeError when `pageSize` is not a whole number of at least one.
 */
export const listIpfsEligibleImages = async ({
  after,
  pageSize,
}: {
  after: string | null
  pageSize: number
}): Promise<IpfsEligiblePage> => {
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new RangeError(`pageSize must be a whole number of at least one, got ${pageSize}`)
  }
  const rows = await getDrizzle()
    .selectDistinctOn([s.image.contentSha256], {
      sha256: s.image.contentSha256,
      byteSize: s.image.byteSize,
      ext: s.image.ext,
    })
    .from(s.image)
    .where(
      and(
        isNotNull(s.image.contentSha256),
        gt(s.image.byteSize, 0),
        inArray(s.image.ext, [...PUBLISHABLE_RASTER_EXTS]),
        after === null ? undefined : gt(s.image.contentSha256, after),
      ),
    )
    .orderBy(asc(s.image.contentSha256), asc(s.image.ext))
    .limit(pageSize)

  const images: IpfsEligibleImage[] = rows.map((row) => ({
    // The WHERE clause admits only rows with a digest, and an extension from the publishable map.
    sha256: row.sha256 as string,
    byteSize: Number(row.byteSize),
    ext: row.ext,
    contentType: PUBLISHABLE_RASTER_CONTENT_TYPES[row.ext] as string,
  }))
  return {
    images,
    nextCursor: images.length < pageSize ? null : images[images.length - 1].sha256,
  }
}
