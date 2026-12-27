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
