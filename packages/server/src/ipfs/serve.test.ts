import { describe, expect, it, vi } from 'vitest'
import { hashBytes } from '../image-store/hash'
import { createIpfsObjectHandler } from './serve'

vi.mock('../logger', () => ({ log: vi.fn() }))

const CID = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi'
const BYTES = Buffer.from('{"tokens":[]}\n')

/** A response that records what the handler set and sent. Each call returns the same object, as Express does. */
const fakeResponse = () => {
  const recorded = {
    status: 200,
    headers: {} as Record<string, string>,
    body: undefined as unknown,
    sent: undefined as unknown,
  }
  const response = {
    status: (code: number) => {
      recorded.status = code
      return response
    },
    set: (nameOrHeaders: string | Record<string, string>, value?: string) => {
      if (typeof nameOrHeaders === 'string') recorded.headers[nameOrHeaders.toLowerCase()] = value as string
      else for (const [name, headerValue] of Object.entries(nameOrHeaders)) recorded.headers[name] = headerValue
      return response
    },
    json: (body: unknown) => {
      recorded.body = body
      return response
    },
    send: (body: unknown) => {
      recorded.sent = body
      return response
    },
  }
  return { response, recorded }
}

const run = async (
  options: {
    findPublishedObject: (cid: string) => Promise<unknown>
    store: { get: (sha256: string) => Promise<unknown> }
  },
  params: Record<string, string> = { cid: CID },
) => {
  const { response, recorded } = fakeResponse()
  await createIpfsObjectHandler({
    findPublishedObject: options.findPublishedObject as never,
    getStore: () => options.store as never,
  })({ params } as never, response as never, (() => undefined) as never)
  return recorded
}

describe('GET /ipfs/:cid', () => {
  it('refuses a value that is not a content identifier, without a lookup', async () => {
    const findPublishedObject = vi.fn(async () => null)
    const recorded = await run({ findPublishedObject, store: { get: vi.fn() } }, { cid: '../etc' })
    expect(recorded.status).toBe(400)
    expect(recorded.body).toEqual({ error: 'not an IPFS content identifier' })
    expect(recorded.headers['cache-control']).toBe('no-store')
    expect(recorded.headers['content-security-policy']).toContain("default-src 'none'")
    expect(findPublishedObject).not.toHaveBeenCalled()
  })

  it('answers 404 for a content identifier this server did not publish', async () => {
    const recorded = await run({ findPublishedObject: async () => null, store: { get: vi.fn() } })
    expect(recorded.status).toBe(404)
    expect(recorded.headers['cache-control']).toBe('no-store')
  })

  it('answers 404 when the stored bytes are missing', async () => {
    const recorded = await run({
      findPublishedObject: async () => ({ sha256: hashBytes(BYTES), kind: 'list-snapshot' }),
      store: { get: async () => null },
    })
    expect(recorded.status).toBe(404)
    expect(recorded.body).toEqual({ error: 'the stored bytes for this content are missing' })
  })

  it('refuses bytes whose digest is not the one it published', async () => {
    const recorded = await run({
      findPublishedObject: async () => ({ sha256: 'f'.repeat(64), kind: 'list-snapshot' }),
      store: { get: async () => BYTES },
    })
    expect(recorded.status).toBe(500)
    expect(recorded.sent).toBeUndefined()
  })

  it('sends the published bytes as JSON, immutable, with the CID as the ETag', async () => {
    const recorded = await run({
      findPublishedObject: async () => ({ sha256: hashBytes(BYTES), kind: 'list-snapshot' }),
      store: { get: async () => BYTES },
    })
    expect(recorded.status).toBe(200)
    expect(recorded.sent).toBe(BYTES)
    expect(recorded.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(recorded.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(recorded.headers.etag).toBe(`"${CID}"`)
    expect(recorded.headers['x-content-type-options']).toBe('nosniff')
    expect(recorded.headers['content-security-policy']).toContain('sandbox')
  })

  it('sends an unknown kind as opaque bytes', async () => {
    const recorded = await run({
      findPublishedObject: async () => ({ sha256: hashBytes(BYTES), kind: 'future-kind' }),
      store: { get: async () => BYTES },
    })
    expect(recorded.headers['content-type']).toBe('application/octet-stream')
  })
})

describe('the media type of a published object', () => {
  const sha256 = hashBytes(BYTES)

  it('sends a recorded media type ahead of the kind', async () => {
    const recorded = await run({
      findPublishedObject: async () => ({ sha256, kind: 'image', contentType: 'image/png' }),
      store: { get: async () => BYTES },
    })
    expect(recorded.headers['content-type']).toBe('image/png')
  })

  it('answers 404 for a recorded vector type, without reading the store', async () => {
    const get = vi.fn(async () => BYTES)
    const recorded = await run({
      findPublishedObject: async () => ({ sha256, kind: 'image', contentType: 'image/svg+xml' }),
      store: { get },
    })
    expect(recorded.status).toBe(404)
    expect(get).not.toHaveBeenCalled()
  })

  it('sends the notice as plain text', async () => {
    const recorded = await run({
      findPublishedObject: async () => ({ sha256, kind: 'notice', contentType: null }),
      store: { get: async () => BYTES },
    })
    expect(recorded.headers['content-type']).toBe('text/plain; charset=utf-8')
  })
})
