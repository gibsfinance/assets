/**
 * @module picture-extension
 * Names a picture's format from its first bytes. The address a picture came from is never consulted, so a
 * file called `.png` that is really a JPEG is read as a JPEG, and an address with no extension still loads.
 */
import { type EmbeddedRasterFormat, sniffRasterFormat } from './svg-raster-embed'

const EXTENSION_BY_RASTER_FORMAT: Readonly<Record<EmbeddedRasterFormat, string>> = {
  png: '.png',
  jpeg: '.jpg',
  gif: '.gif',
  webp: '.webp',
  avif: '.avif',
}

const MEDIA_TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
}

/** Vector markup opens with `<svg` or an XML declaration, after any whitespace (SVG 1.1 and 2, XML 1.0). */
const VECTOR_OPENING = /^\s*(<svg|<\?xml)/i

/**
 * The extension the sanitizer is given for a picture, read from its bytes.
 *
 * @param bytes The picture's bytes.
 * @returns `.png`, `.jpg`, `.gif`, `.webp`, `.avif` or `.svg`, or undefined when the bytes are none of them.
 */
export function pictureExtensionOfBytes(bytes: Buffer): string | undefined {
  const raster = sniffRasterFormat(bytes)
  if (raster) return EXTENSION_BY_RASTER_FORMAT[raster]
  if (VECTOR_OPENING.test(bytes.subarray(0, 512).toString('latin1'))) return '.svg'
  return undefined
}

/**
 * The media type of a picture, read from its bytes.
 *
 * @param bytes The picture's bytes.
 * @returns The media type, or undefined when the bytes are not a supported picture.
 */
export function mediaTypeOfBytes(bytes: Buffer): string | undefined {
  const extension = pictureExtensionOfBytes(bytes)
  return extension === undefined ? undefined : MEDIA_TYPE_BY_EXTENSION[extension]
}
