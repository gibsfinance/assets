/**
 * @module read-capped
 * Reads a response body only up to a size limit, for bodies a stranger controls.
 */

/**
 * Read a response body up to `maxBytes`. Null when it is longer, in which case the rest is never read.
 *
 * @param response - The response whose body to read.
 * @param maxBytes - The most bytes to accept.
 * @returns The body, or null when it is missing or longer than `maxBytes`.
 */
export async function readCapped(response: Response, maxBytes: number): Promise<Buffer | null> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel()
    return null
  }
  if (!response.body) return null
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > maxBytes) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

/**
 * Largest image a collector downloads from an address a list chose. 2 of 101,544 stored images were
 * larger on 2026-12-27; the cap keeps a fast host from filling memory within the download's time limit.
 */
export const DOWNLOADED_IMAGE_MAX_BYTES = 16 * 1024 * 1024

/**
 * The body of an image download, read only up to {@link DOWNLOADED_IMAGE_MAX_BYTES}.
 *
 * @param response - The download's response.
 * @returns The bytes, or null for an answer that is not a success.
 * @throws When the body is over the limit, or is a page that redirects in the browser.
 */
export const imageResponseToBuffer = async (response: Response): Promise<Buffer | null> => {
  if (!response.ok) return null
  const body = await readCapped(response, DOWNLOADED_IMAGE_MAX_BYTES)
  if (!body) throw new Error(`image is empty or over ${DOWNLOADED_IMAGE_MAX_BYTES} bytes`)
  if (body.toString('utf-8').includes('window')) throw new Error('redirected')
  return body
}
