import express from 'express'
import request from 'supertest'
import { describe, expect, it, vi, type Mock } from 'vitest'
import { x402Client } from '@x402/core/client'
import {
  decodePaymentRequiredHeader,
  decodePaymentSignatureHeader,
  encodePaymentSignatureHeader,
} from '@x402/core/http'
import type { FacilitatorClient } from '@x402/core/server'
import { ExactEvmScheme as ExactEvmClientScheme } from '@x402/evm/exact/client'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { createMemoryBillingStore } from '../../billing/__testing__/memory-store'
import type { BillingSettings } from '../../billing/settings'
import { createSession } from '../../billing/sign-in'
import type { BillingStore } from '../../billing/store'
import { createBillingRouter } from '.'

/**
 * The top-up route's order of writes: record the payment, settle it, then credit it. Each failure point is
 * checked against what the store holds afterwards. The facilitator is a fake, as in `index.test.ts`.
 */

const PAY_TO = '0x1111111111111111111111111111111111111111'
const NETWORK = 'eip155:84532'
const NOW = new Date()
const payer = privateKeyToAccount(generatePrivateKey())
const SESSION_WALLET = '0x00000000000000000000000000000000000000c3'
const OTHER_WALLET = '0x00000000000000000000000000000000000000d4'
const TRANSACTION = `0x${'cd'.repeat(32)}`

const settings: BillingSettings = {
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
}

/** A facilitator that accepts every payment and settles it with a fixed transaction. */
const fakeFacilitator = (): FacilitatorClient & Record<string, Mock> =>
  ({
    getSupported: vi.fn(async () => ({
      kinds: [{ x402Version: 2, scheme: 'exact', network: NETWORK }],
      extensions: [],
      signers: {},
    })),
    verify: vi.fn(async () => ({ isValid: true, payer: payer.address })),
    settle: vi.fn(async () => ({ success: true, payer: payer.address, transaction: TRANSACTION, network: NETWORK })),
  }) as unknown as FacilitatorClient & Record<string, Mock>

/** The route with one attempt per write, so a failing write fails at once. */
const appWith = (store: BillingStore, facilitator: FacilitatorClient = fakeFacilitator()) => {
  const app = express()
  app.use(
    '/billing',
    createBillingRouter({
      getStore: async () => store,
      settings,
      createFacilitator: () => facilitator,
      creditRetry: { attempts: 1, retryDelayMs: 0 },
    }),
  )
  return app
}

const cookieFor = async (store: BillingStore, walletAddress = SESSION_WALLET): Promise<string> => {
  const session = await createSession({ store, walletAddress, now: NOW })
  return `gib_session=${session.token}`
}

/** A payment header for a new top-up, signed the way a wallet signs it. */
const freshHeader = async (app: express.Express, cookie: string): Promise<string> => {
  const challenge = await request(app).post('/billing/top-up?amount=5').set('Cookie', cookie)
  const client = new x402Client().setSpendControls(false).register(NETWORK, new ExactEvmClientScheme(payer))
  const payload = await client.createPaymentPayload(decodePaymentRequiredHeader(challenge.headers['payment-required']))
  return encodePaymentSignatureHeader(payload)
}

/** Posts a top-up with a payment header. */
const pay = (app: express.Express, cookie: string, header: string) =>
  request(app).post('/billing/top-up?amount=5').set('Cookie', cookie).set('PAYMENT-SIGNATURE', header)

/** The key the store uses for a header's payment, read the way the route reads it. */
const keyOfHeader = (header: string) => {
  const decoded = decodePaymentSignatureHeader(header)
  return {
    chain: decoded.accepted.network,
    asset: decoded.accepted.asset.toLowerCase(),
    payer: payer.address.toLowerCase(),
    nonce: (decoded.payload as { authorization: { nonce: string } }).authorization.nonce.toLowerCase(),
  }
}

describe('POST /billing/top-up: the order of writes', () => {
  it('records the payment before settling it, then credits it', async () => {
    const store = createMemoryBillingStore()
    const facilitator = fakeFacilitator()
    let recordsAtSettlement = -1
    ;(facilitator.settle as unknown as Mock).mockImplementation(async () => {
      recordsAtSettlement = store.pendingCredits.length
      return { success: true, payer: payer.address, transaction: TRANSACTION, network: NETWORK }
    })
    const app = appWith(store, facilitator)
    const cookie = await cookieFor(store)
    const response = await pay(app, cookie, await freshHeader(app, cookie))
    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({ credited: true, transactionHash: TRANSACTION, walletAddress: SESSION_WALLET })
    expect(recordsAtSettlement).toBe(1)
    expect(store.pendingCredits).toEqual([
      expect.objectContaining({ status: 'credited', transactionHash: TRANSACTION }),
    ])
    expect(store.ledger).toHaveLength(1)
  })

  it('keeps a settled payment as settled, and answers 500 with its hash, when the ledger write fails', async () => {
    const store = createMemoryBillingStore()
    const failing: BillingStore = {
      ...store,
      creditSettledPayment: vi.fn(async () => {
        throw new Error('ledger write refused')
      }),
    }
    const app = appWith(failing)
    const cookie = await cookieFor(store)
    const response = await pay(app, cookie, await freshHeader(app, cookie))
    expect(response.status).toBe(500)
    expect(response.body).toMatchObject({ transactionHash: TRANSACTION, walletAddress: SESSION_WALLET })
    expect(store.pendingCredits).toEqual([expect.objectContaining({ status: 'settled', transactionHash: TRANSACTION })])
    expect(store.ledger).toHaveLength(0)
  })

  it('answers 500 with the hash, and leaves the row pending, when the settled record cannot be written', async () => {
    const store = createMemoryBillingStore()
    const failing: BillingStore = {
      ...store,
      markPendingSettled: vi.fn(async () => {
        throw new Error('database unreachable')
      }),
    }
    const app = appWith(failing)
    const cookie = await cookieFor(store)
    const response = await pay(app, cookie, await freshHeader(app, cookie))
    expect(response.status).toBe(500)
    expect(response.body).toMatchObject({ transactionHash: TRANSACTION })
    expect(store.pendingCredits).toEqual([expect.objectContaining({ status: 'pending', transactionHash: null })])
  })

  it('refuses before settling when the payment cannot be recorded, so nothing is charged', async () => {
    const store = createMemoryBillingStore()
    const facilitator = fakeFacilitator()
    const failing: BillingStore = {
      ...store,
      recordPendingCredit: vi.fn(async () => {
        throw new Error('database unreachable')
      }),
    }
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const app = appWith(failing, facilitator)
    const cookie = await cookieFor(store)
    const response = await pay(app, cookie, await freshHeader(app, cookie))
    logged.mockRestore()
    expect(response.status).toBe(503)
    expect(facilitator.settle).not.toHaveBeenCalled()
  })
})

describe('POST /billing/top-up: resends', () => {
  it('completes a resent settled payment without verifying or settling it again', async () => {
    const store = createMemoryBillingStore()
    const facilitator = fakeFacilitator()
    const failing: BillingStore = {
      ...store,
      creditSettledPayment: vi.fn(async () => {
        throw new Error('ledger write refused')
      }),
    }
    const cookie = await cookieFor(store)
    const firstApp = appWith(failing, facilitator)
    const header = await freshHeader(firstApp, cookie)
    await pay(firstApp, cookie, header)

    const response = await pay(appWith(store, facilitator), cookie, header)
    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({ credited: true, transactionHash: TRANSACTION })
    expect(store.ledger).toHaveLength(1)
    expect(facilitator.verify).toHaveBeenCalledTimes(1)
    expect(facilitator.settle).toHaveBeenCalledTimes(1)
  })

  it('answers a resend of a credited payment with its receipt, and credits nothing', async () => {
    const store = createMemoryBillingStore()
    const facilitator = fakeFacilitator()
    const app = appWith(store, facilitator)
    const cookie = await cookieFor(store)
    const header = await freshHeader(app, cookie)
    await pay(app, cookie, header)
    const response = await pay(app, cookie, header)
    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({ credited: false, transactionHash: TRANSACTION })
    expect(store.ledger).toHaveLength(1)
    expect(facilitator.settle).toHaveBeenCalledTimes(1)
  })

  it('refuses a resend from another account, and a resend of an expired authorisation', async () => {
    const store = createMemoryBillingStore()
    const app = appWith(store)
    const cookie = await cookieFor(store)
    const header = await freshHeader(app, cookie)
    const key = keyOfHeader(header)
    await store.recordPendingCredit({ ...key, walletAddress: SESSION_WALLET, amountMicroDollars: 5_000_000 })
    await store.markPendingExpired(key)

    expect((await pay(app, cookie, header)).status).toBe(409)
    const otherCookie = await cookieFor(store, OTHER_WALLET)
    expect((await pay(app, otherCookie, header)).status).toBe(409)
  })

  it('answers 400 for a payment signature that does not decode', async () => {
    const store = createMemoryBillingStore()
    const app = appWith(store)
    const cookie = await cookieFor(store)
    expect((await pay(app, cookie, 'not-a-payment')).status).toBe(400)
  })
})
