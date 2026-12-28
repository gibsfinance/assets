import { describe, expect, it, vi } from 'vitest'
import { createRemoteImageLoader } from './remote-image'

// A PNG signature followed by filler, so the format is read from the bytes.
const pngOf = (size: number) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(size, 0)])
const svgOf = (size: number) =>
  Buffer.concat([Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), Buffer.alloc(size, 0x20)])

/** A loader whose fetch answers the given bytes, with the vector cap at 512 KB and the raster cap at 8 MB. */
const loaderServing = (body: Buffer) => {
  const sanitize = vi.fn(async (bytes: Buffer) => bytes)
  const loader = createRemoteImageLoader({
    fetchImpl: async () => new Response(body),
    sanitize,
    maxBytes: 8 * 1024 * 1024,
    vectorMaxBytes: 512 * 1024,
  })
  return { loader, sanitize }
}

describe('remote image vector cap', () => {
  it('refuses an SVG over the vector cap before the sanitizer runs', async () => {
    const { loader, sanitize } = loaderServing(svgOf(600 * 1024))
    expect(await loader.load({ uri: 'https://example.test/big.svg', ext: '' })).toBeNull()
    expect(sanitize).not.toHaveBeenCalled()
  })

  it('sanitizes a raster of the same size, which keeps the raster cap', async () => {
    const { loader, sanitize } = loaderServing(pngOf(600 * 1024))
    expect(await loader.load({ uri: 'https://example.test/big.png', ext: '' })).not.toBeNull()
    expect(sanitize).toHaveBeenCalledTimes(1)
  })
})
