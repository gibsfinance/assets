import { afterEach, describe, expect, it, vi } from 'vitest'
import { HTTPFacilitatorClient } from '@x402/core/server'
import { createHttpFacilitator } from './facilitator'

const URL_BASE = 'https://facilitator.test'
const BEARER = 'test-bearer-value'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('createHttpFacilitator', () => {
  it('sends the bearer value as an Authorization header on verify, settle and supported', async () => {
    const client = createHttpFacilitator({ url: URL_BASE, bearerKey: BEARER })
    expect(client).toBeInstanceOf(HTTPFacilitatorClient)
    for (const path of ['verify', 'settle', 'supported']) {
      const result = await (client as HTTPFacilitatorClient).createAuthHeaders(path)
      expect(result.headers).toEqual({ Authorization: `Bearer ${BEARER}` })
    }
  })

  it('puts the header on the request the facilitator receives', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ kinds: [], extensions: [], signers: {} }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    )
    vi.stubGlobal('fetch', fetchMock)
    await createHttpFacilitator({ url: URL_BASE, bearerKey: BEARER }).getSupported()
    const headers = new Headers((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1]?.headers)
    expect(headers.get('authorization')).toBe(`Bearer ${BEARER}`)
  })

  it('sends no Authorization header when no bearer value is set', async () => {
    const client = createHttpFacilitator({ url: URL_BASE, bearerKey: null })
    const result = await (client as HTTPFacilitatorClient).createAuthHeaders('supported')
    expect(result.headers).toEqual({})
  })
})
