import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addPin, fetchBillingStatus, fetchPinPreview, fetchPins, fetchUsage, removePin } from './pins-api'
import { RequestFailure } from './account-api'

const ADDRESS = '0x7e6E0F1d8C54D2F9a6c8B0E5f2d1C3A4B5e6F708'

/** A fetch that answers every call with the given status and body. */
const answer = (status: number, body: unknown = {}) =>
  vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
    Promise.resolve(
      new Response(status === 204 ? null : JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  )

describe('pins-api', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', answer(200, { pins: [] }))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('reads the pinned contracts', async () => {
    vi.stubGlobal('fetch', answer(200, { pins: [{ chainId: 1, address: ADDRESS }] }))
    expect(await fetchPins()).toEqual([{ chainId: 1, address: ADDRESS }])
  })
  it('asks for the usage of the given number of days', async () => {
    const fetchMock = answer(200, { days: [] })
    vi.stubGlobal('fetch', fetchMock)
    expect(await fetchUsage(30)).toEqual([])
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/account\/usage\?days=30$/)
  })
  it('reads the billing status', async () => {
    vi.stubGlobal('fetch', answer(200, { enabled: false, network: { chainId: 8453, name: 'Base' } }))
    expect(await fetchBillingStatus()).toMatchObject({ enabled: false })
  })
  it('sends the chain and address for a preview', async () => {
    const fetchMock = answer(200, { name: 'Azuki', standard: 'ERC-721', dailyCostMicroDollars: 300_000 })
    vi.stubGlobal('fetch', fetchMock)
    expect(await fetchPinPreview(1, ADDRESS)).toEqual({
      name: 'Azuki',
      standard: 'ERC-721',
      dailyCostMicroDollars: 300_000,
    })
    expect(String(fetchMock.mock.calls[0][0])).toContain(`/account/pins/preview?chainId=1&address=${ADDRESS}`)
  })
  it('returns the new pin when the server accepts it', async () => {
    const fetchMock = answer(201, { chainId: 1, address: ADDRESS })
    vi.stubGlobal('fetch', fetchMock)
    expect(await addPin(1, ADDRESS)).toEqual({ kind: 'added', pin: { chainId: 1, address: ADDRESS } })
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ chainId: 1, address: ADDRESS }),
    })
  })
  it('reports a duplicate and a non-token contract as answers, not failures', async () => {
    vi.stubGlobal('fetch', answer(409))
    expect(await addPin(1, ADDRESS)).toEqual({ kind: 'already-pinned' })
    vi.stubGlobal('fetch', answer(422, { error: 'not-a-token-contract' }))
    expect(await addPin(1, ADDRESS)).toEqual({ kind: 'not-a-token-contract' })
  })
  it('throws with the status for any other add failure', async () => {
    vi.stubGlobal('fetch', answer(500))
    await expect(addPin(1, ADDRESS)).rejects.toBeInstanceOf(RequestFailure)
  })
  it('removes a pin and treats anything but 204 as a failure', async () => {
    vi.stubGlobal('fetch', answer(204))
    await expect(removePin(1, ADDRESS)).resolves.toBeUndefined()
    vi.stubGlobal('fetch', answer(404))
    await expect(removePin(1, ADDRESS)).rejects.toMatchObject({ status: 404 })
  })
})
