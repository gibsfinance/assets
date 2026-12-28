import { describe, expect, it, vi } from 'vitest'
import { createRemoteImageLoader, REMOTE_IMAGE_SHED } from './remote-image'

// A PNG signature followed by filler, so the format is read from the bytes.
const pngOf = (size: number) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(size, 0)])
const svgOf = (size: number) =>
  Buffer.concat([Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), Buffer.alloc(size, 0x20)])

/** A loader whose fetch answers the given bytes, with the vector cap at 512 KB and the raster cap at 8 MB. */
const loaderServing = (body: Buffer) => {
  const sanitize = vi.fn(async (bytes: Buffer) => bytes)
  const loader = createRemoteImageLoader({
    fetchImpl: async () => new Response(new Uint8Array(body)),
    sanitize,
    maxBytes: 8 * 1024 * 1024,
    vectorMaxBytes: 512 * 1024,
  })
  return { loader, sanitize }
}

describe('remote image transient failures', () => {
  it('sheds a failed download when transient failures are shed, and charges it otherwise', async () => {
    const failing = async () => {
      throw new TypeError('connection reset')
    }
    const shedding = createRemoteImageLoader({
      fetchImpl: failing,
      sanitize: async (bytes: Buffer) => bytes,
      shedTransientFailures: true,
    })
    const charging = createRemoteImageLoader({ fetchImpl: failing, sanitize: async (bytes: Buffer) => bytes })
    expect(await shedding.load({ uri: 'https://example.test/a.png', ext: '' })).toBe(REMOTE_IMAGE_SHED)
    expect(await charging.load({ uri: 'https://example.test/a.png', ext: '' })).toBeNull()
  })
})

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
