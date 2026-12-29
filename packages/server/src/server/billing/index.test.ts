import express from 'express'
import request from 'supertest'
import { describe, expect, it, vi, type Mock } from 'vitest'
import { x402Client } from '@x402/core/client'
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from '@x402/core/http'
import type { FacilitatorClient, x402HTTPResourceServer } from '@x402/core/server'
import { ExactEvmScheme as ExactEvmClientScheme } from '@x402/evm/exact/client'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { createMemoryBillingStore } from '../../billing/__testing__/memory-store'
import type { BillingSettings } from '../../billing/settings'
import { createSession } from '../../billing/sign-in'
import type { CreditRetryOptions } from '../../billing/pending-credit'
import { TOP_UP_PATH } from '../../billing/top-up'
import { adapterOf, createBillingRouter } from '.'

describe('adapterOf', () => {
  it('reads the method, path, address and headers of the request it wraps', () => {
    const req = {
      method: 'POST',
      protocol: 'https',
      originalUrl: '/billing/top-up?amount=5',
      get: (name: string) => (name === 'host' ? 'gib.test' : undefined),
    } as unknown as Parameters<typeof adapterOf>[0]
    const adapter = adapterOf(req)
    expect(adapter.getMethod()).toBe('POST')
    expect(adapter.getPath()).toBe(TOP_UP_PATH)
    expect(adapter.getUrl()).toBe('https://gib.test/billing/top-up?amount=5')
    expect(adapter.getHeader('x-missing')).toBeUndefined()
  })
})

/**
 * The top-up route against a fake facilitator: no network, no funds. The payer signs a real EIP-3009
 * authorisation with a generated key; the facilitator's settle answers with a transaction the test chooses.
 */

const PAY_TO = '0x1111111111111111111111111111111111111111'
const NETWORK = 'eip155:84532'
const NOW = new Date()
const payer = privateKeyToAccount(generatePrivateKey())
const SESSION_WALLET = '0x00000000000000000000000000000000000000c3'
const TRANSACTION = `0x${'cd'.repeat(32)}`

const settingsWith = (overrides: Partial<BillingSettings>): BillingSettings => ({
  signInDomain: 'gib.test',
  network: 'base-sepolia',
  paymentChainId: 84532,
  payTo: PAY_TO,
  facilitatorUrl: 'https://facilitator.test',
  facilitatorKey: null,
  dollarsPerCredit: 1,
  slotMonthlyDollars: 10,
  slotItemCap: 10_000,
  slotByteCap: 1_073_741_824,
  graceDays: 7,
  ...overrides,
})

/** A facilitator that accepts every payment and settles it with `transaction`. */
const fakeFacilitator = (transaction = TRANSACTION): FacilitatorClient & Record<string, ReturnType<typeof vi.fn>> =>
  ({
    getSupported: vi.fn(async () => ({
      kinds: [{ x402Version: 2, scheme: 'exact', network: NETWORK }],
      extensions: [],
      signers: {},
    })),
    verify: vi.fn(async () => ({ isValid: true, payer: payer.address })),
    settle: vi.fn(async () => ({ success: true, payer: payer.address, transaction, network: NETWORK })),
  }) as unknown as FacilitatorClient & Record<string, ReturnType<typeof vi.fn>>

const appWith = (input: {
  store: ReturnType<typeof createMemoryBillingStore>
  settings?: BillingSettings
  facilitator?: FacilitatorClient
  createServer?: (value: { payTo: string; facilitator: FacilitatorClient }) => x402HTTPResourceServer
  creditRetry?: CreditRetryOptions
}) => {
  const app = express()
  app.use(
    '/billing',
    createBillingRouter({
      getStore: async () => input.store,
      settings: input.settings ?? settingsWith({}),
      createFacilitator: () => input.facilitator ?? fakeFacilitator(),
      createServer: input.createServer,
      creditRetry: input.creditRetry,
    }),
  )
  return app
}

const signedInCookie = async (store: ReturnType<typeof createMemoryBillingStore>): Promise<string> => {
  const session = await createSession({ store, walletAddress: SESSION_WALLET, now: NOW })
  return `gib_session=${session.token}`
}

/** The payment header a wallet would send after reading the 402 answer. */
const paymentHeaderFor = async (paymentRequired: string): Promise<string> => {
  const client = new x402Client().setSpendControls(false).register(NETWORK, new ExactEvmClientScheme(payer))
  const payload = await client.createPaymentPayload(decodePaymentRequiredHeader(paymentRequired))
  return encodePaymentSignatureHeader(payload)
}

describe('POST /billing/top-up', () => {
  it('answers 503 while billing is off, before anything else', async () => {
    const store = createMemoryBillingStore()
    const app = appWith({ store, settings: settingsWith({ payTo: null, facilitatorUrl: null }) })
    const response = await request(app).post('/billing/top-up?amount=5')
    expect(response.status).toBe(503)
    expect(response.headers['cache-control']).toBe('no-store')
  })

  it('refuses an amount that is not whole cents from one dollar to the cap', async () => {
    const app = appWith({ store: createMemoryBillingStore() })
    expect((await request(app).post('/billing/top-up')).status).toBe(400)
    expect((await request(app).post('/billing/top-up?amount=0.5')).status).toBe(400)
    expect((await request(app).post('/billing/top-up?amount=1001')).status).toBe(400)
    expect((await request(app).post('/billing/top-up?amount=1&amount=2')).status).toBe(400)
  })

  it('refuses a top-up from someone not signed in, and asks for no payment', async () => {
    const facilitator = fakeFacilitator()
    const app = appWith({ store: createMemoryBillingStore(), facilitator })
    const response = await request(app).post('/billing/top-up?amount=5')
    expect(response.status).toBe(401)
    expect(facilitator.verify).not.toHaveBeenCalled()
  })

  it('answers 402 with payment terms for the configured network, then credits one settled payment', async () => {
    const store = createMemoryBillingStore()
    const facilitator = fakeFacilitator()
    const app = appWith({ store, facilitator })
    const cookie = await signedInCookie(store)

    const challenge = await request(app).post('/billing/top-up?amount=5').set('Cookie', cookie)
    expect(challenge.status).toBe(402)
    const header = await paymentHeaderFor(challenge.headers['payment-required'])

    const paid = await request(app)
      .post('/billing/top-up?amount=5')
      .set('Cookie', cookie)
      .set('PAYMENT-SIGNATURE', header)
    expect(paid.status).toBe(200)
    expect(paid.body).toEqual({
      credited: true,
      amountMicroDollars: 5_000_000,
      chain: NETWORK,
      transactionHash: TRANSACTION,
      walletAddress: SESSION_WALLET,
    })
    expect(store.ledger).toHaveLength(1)
    expect(store.ledger[0]).toMatchObject({
      amountMicroDollars: 5_000_000,
      chain: NETWORK,
      transactionHash: TRANSACTION,
    })
  })

  it('credits the signed-in account, never the wallet that paid', async () => {
    const store = createMemoryBillingStore()
    const app = appWith({ store })
    const cookie = await signedInCookie(store)
    const challenge = await request(app).post('/billing/top-up?amount=2').set('Cookie', cookie)
    const header = await paymentHeaderFor(challenge.headers['payment-required'])
    await request(app).post('/billing/top-up?amount=2').set('Cookie', cookie).set('PAYMENT-SIGNATURE', header)
    expect(store.ledger.map((row) => row.walletAddress)).toEqual([SESSION_WALLET])
    expect(store.ledger.some((row) => row.walletAddress === payer.address.toLowerCase())).toBe(false)
  })

  it('never credits one settled payment twice, even when the same payment is sent again', async () => {
    const store = createMemoryBillingStore()
    const app = appWith({ store })
    const cookie = await signedInCookie(store)
    const challenge = await request(app).post('/billing/top-up?amount=5').set('Cookie', cookie)
    const header = await paymentHeaderFor(challenge.headers['payment-required'])
    const first = await request(app)
      .post('/billing/top-up?amount=5')
      .set('Cookie', cookie)
      .set('PAYMENT-SIGNATURE', header)
    const second = await request(app)
      .post('/billing/top-up?amount=5')
      .set('Cookie', cookie)
      .set('PAYMENT-SIGNATURE', header)
    expect(first.body.credited).toBe(true)
    expect(second.status).toBe(200)
    expect(second.body.credited).toBe(false)
    expect(store.ledger).toHaveLength(1)
    expect(store.ledger[0].amountMicroDollars).toBe(5_000_000)
  })

  it('credits nothing when settlement fails', async () => {
    const store = createMemoryBillingStore()
    const facilitator = fakeFacilitator()
    ;(facilitator.settle as unknown as Mock).mockResolvedValue({
      success: false,
      errorReason: 'insufficient_funds',
      transaction: '',
      network: NETWORK,
    })
    const app = appWith({ store, facilitator })
    const cookie = await signedInCookie(store)
    const challenge = await request(app).post('/billing/top-up?amount=5').set('Cookie', cookie)
    const header = await paymentHeaderFor(challenge.headers['payment-required'])
    const response = await request(app)
      .post('/billing/top-up?amount=5')
      .set('Cookie', cookie)
      .set('PAYMENT-SIGNATURE', header)
    expect(response.status).toBe(402)
    expect(store.ledger).toHaveLength(0)
  })

  it('answers 503 when the facilitator cannot be reached at start-up', async () => {
    const facilitator = fakeFacilitator()
    ;(facilitator.getSupported as unknown as Mock).mockRejectedValue(new Error('facilitator down'))
    const store = createMemoryBillingStore()
    const app = appWith({ store, facilitator })
    const cookie = await signedInCookie(store)
    const response = await request(app).post('/billing/top-up?amount=5').set('Cookie', cookie)
    expect(response.status).toBe(503)
    expect(response.body).toEqual({ error: 'payment service unavailable' })
  })

  it('answers 500 rather than charge when the route has no price', async () => {
    const store = createMemoryBillingStore()
    const server = { initialize: async () => {}, processHTTPRequest: async () => ({ type: 'no-payment-required' }) }
    const app = appWith({ store, createServer: () => server as unknown as x402HTTPResourceServer })
    const cookie = await signedInCookie(store)
    const response = await request(app).post('/billing/top-up?amount=5').set('Cookie', cookie)
    expect(response.status).toBe(500)
    expect(store.ledger).toHaveLength(0)
  })

  it('answers 500 with the receipt when a settled payment cannot be credited on a resend', async () => {
    const memory = createMemoryBillingStore()
    const store = {
      ...memory,
      creditSettledPayment: async () => {
        throw new Error('database is down')
      },
    }
    const app = appWith({ store, creditRetry: { attempts: 1, retryDelayMs: 0 } })
    const cookie = await signedInCookie(memory)
    const challenge = await request(app).post('/billing/top-up?amount=5').set('Cookie', cookie)
    const header = await paymentHeaderFor(challenge.headers['payment-required'])
    const send = () =>
      request(app).post('/billing/top-up?amount=5').set('Cookie', cookie).set('PAYMENT-SIGNATURE', header)
    expect((await send()).status).toBe(500)
    const resend = await send()
    expect(resend.status).toBe(500)
    expect(resend.body).toMatchObject({
      error: expect.stringContaining('not written yet'),
      transactionHash: TRANSACTION,
    })
  })

  it('refuses a signature that names no payer and nonce, before any verify call', async () => {
    const store = createMemoryBillingStore()
    const facilitator = fakeFacilitator()
    const app = appWith({ store, facilitator })
    const cookie = await signedInCookie(store)
    const accepted = { scheme: 'exact', network: NETWORK, asset: '0x0', payTo: PAY_TO, amount: '5000000' }
    const headers = [
      { x402Version: 2, accepted, payload: {} },
      { x402Version: 2, accepted, payload: { authorization: { nonce: '0x01' } } },
    ]
    for (const signature of headers) {
      const header = encodePaymentSignatureHeader(
        signature as unknown as Parameters<typeof encodePaymentSignatureHeader>[0],
      )
      const response = await request(app)
        .post('/billing/top-up?amount=5')
        .set('Cookie', cookie)
        .set('PAYMENT-SIGNATURE', header)
      expect(response.status).toBe(400)
      expect(response.body).toEqual({ error: 'payment has no authorization' })
    }
    expect(facilitator.verify as unknown as Mock).not.toHaveBeenCalled()
  })

  it('answers 503 with the default facilitator when its address refuses connections', async () => {
    const store = createMemoryBillingStore()
    const app = express()
    const settings = settingsWith({ facilitatorUrl: 'http://127.0.0.1:9' })
    app.use('/billing', createBillingRouter({ getStore: async () => store, settings }))
    const cookie = await signedInCookie(store)
    const response = await request(app).post('/billing/top-up?amount=5').set('Cookie', cookie)
    expect(response.status).toBe(503)
  })
})
