import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  fetchLedger,
  fetchSession,
  fetchSignInNonce,
  postSignIn,
  postSignOut,
  probeBillingEnabled,
  RequestFailure,
  requestTopUp,
} from './account-api'

/** A JSON answer with the given status. */
const respond = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('fetchSession', () => {
  it('returns the signed-in wallet', async () => {
    fetchMock.mockResolvedValue(respond(200, { walletAddress: '0xabc' }))
    expect(await fetchSession()).toEqual({ walletAddress: '0xabc' })
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ credentials: 'same-origin' })
  })

  it('returns null, not a failure, when no wallet is signed in', async () => {
    fetchMock.mockResolvedValue(respond(401, { error: 'not signed in' }))
    expect(await fetchSession()).toBeNull()
  })

  it('throws with the status for any other failure', async () => {
    fetchMock.mockResolvedValue(respond(500))
    await expect(fetchSession()).rejects.toMatchObject({ status: 500 })
  })
})

describe('fetchLedger', () => {
  it('returns the balance and rows', async () => {
    fetchMock.mockResolvedValue(respond(200, { walletAddress: '0xabc', balanceMicroDollars: 5, rows: [] }))
    expect(await fetchLedger()).toEqual({ walletAddress: '0xabc', balanceMicroDollars: 5, rows: [] })
  })

  it('returns null when no wallet is signed in', async () => {
    fetchMock.mockResolvedValue(respond(401))
    expect(await fetchLedger()).toBeNull()
  })

  it('throws for a server failure', async () => {
    fetchMock.mockResolvedValue(respond(503))
    await expect(fetchLedger()).rejects.toBeInstanceOf(RequestFailure)
  })
})

describe('fetchSignInNonce', () => {
  it('returns the nonce, domain and chains', async () => {
    const body = { nonce: 'n1', expiresAt: '2026-12-27T12:05:00.000Z', domain: 'gib.show', chainIds: [1] }
    fetchMock.mockResolvedValue(respond(200, body))
    expect(await fetchSignInNonce()).toEqual(body)
  })

  it('throws for a failure', async () => {
    fetchMock.mockResolvedValue(respond(500))
    await expect(fetchSignInNonce()).rejects.toMatchObject({ status: 500 })
  })
})

describe('postSignIn', () => {
  it('posts the message and signature as JSON and returns the wallet', async () => {
    fetchMock.mockResolvedValue(respond(200, { walletAddress: '0xabc' }))
    expect(await postSignIn({ message: 'hello', signature: '0xsig' })).toEqual({ walletAddress: '0xabc' })
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body as string)).toEqual({ message: 'hello', signature: '0xsig' })
  })

  it('throws 401 for a refused message', async () => {
    fetchMock.mockResolvedValue(respond(401, { error: 'sign-in refused' }))
    await expect(postSignIn({ message: 'm', signature: 's' })).rejects.toMatchObject({ status: 401 })
  })
})

describe('postSignOut', () => {
  it('resolves when the server signs the session out', async () => {
    fetchMock.mockResolvedValue(respond(200, { signedOut: true }))
    await expect(postSignOut()).resolves.toBeUndefined()
  })

  it('throws when the server fails', async () => {
    fetchMock.mockResolvedValue(respond(500))
    await expect(postSignOut()).rejects.toMatchObject({ status: 500 })
  })
})

describe('probeBillingEnabled', () => {
  it('is false when the server answers 503, which means billing is off', async () => {
    fetchMock.mockResolvedValue(respond(503))
    expect(await probeBillingEnabled()).toBe(false)
  })

  it('throws for any other answer, so a failed check is not read as billing being on', async () => {
    fetchMock.mockResolvedValue(respond(500))
    await expect(probeBillingEnabled()).rejects.toMatchObject({ status: 500 })
  })

  it('is true for the 400 that a request with no amount gets, before any payment is asked for', async () => {
    fetchMock.mockResolvedValue(respond(400))
    expect(await probeBillingEnabled()).toBe(true)
  })
})

describe('requestTopUp', () => {
  it('sends the amount with two decimal places and reports the settled payment', async () => {
    const fetchWithPayment = vi
      .fn()
      .mockResolvedValue(
        respond(200, { credited: true, amountMicroDollars: 5_000_000, chain: 'eip155:8453', transactionHash: '0xabc' }),
      )
    expect(await requestTopUp(fetchWithPayment, 5)).toEqual({
      kind: 'paid',
      credited: true,
      amountMicroDollars: 5_000_000,
      chain: 'eip155:8453',
      transactionHash: '0xabc',
    })
    expect(String(fetchWithPayment.mock.calls[0]?.[0])).toMatch(/\/billing\/top-up\?amount=5\.00$/)
  })

  it('reports billing off for a 503 without reading a payment', async () => {
    const fetchWithPayment = vi.fn().mockResolvedValue(respond(503))
    expect(await requestTopUp(fetchWithPayment, 5)).toEqual({ kind: 'billing-off' })
  })

  it('throws when the payment was not completed', async () => {
    const fetchWithPayment = vi.fn().mockResolvedValue(respond(402, { error: 'payment required' }))
    await expect(requestTopUp(fetchWithPayment, 5)).rejects.toMatchObject({ status: 402 })
  })
})
