/**
 * @module ipfs-publishable
 * Which stored images may be published to IPFS. Rasters only: a vector image is never
 * published, so `.svg` and the legacy `.svg+xml` are absent here by design.
 *
 * This map is the single source for the eligibility query (`db/ipfs-eligible-images.ts`)
 * and for the publisher's check, so the two cannot disagree about an extension.
 */

/** Raster extensions a published copy may carry, each with the media type it is served as. */
export const PUBLISHABLE_RASTER_CONTENT_TYPES: Readonly<Record<string, string>> = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
})

/** The raster extensions, in a stable order, for the eligibility query's `IN` list. */
export const PUBLISHABLE_RASTER_EXTS: readonly string[] = Object.freeze(Object.keys(PUBLISHABLE_RASTER_CONTENT_TYPES))

/**
 * Whether an image with this extension may be published. Pure: the answer depends on the
 * extension alone, so a caller holding only a stored row can decide without reading bytes.
 *
 * @param input.ext - The stored extension, such as `.png`. Null or undefined is never publishable.
 */
export const isPublishableImage = ({ ext }: { ext: string | null | undefined }): boolean =>
  ext != null && Object.hasOwn(PUBLISHABLE_RASTER_CONTENT_TYPES, ext)
