/**
 * @module server/billing
 * `POST /billing/top-up`: a signed-in account pays for credit through x402. Order of checks: billing on, the
 * amount, the signed-in account, then payment. A request without a session is refused before any payment is
 * asked for. Every answer is `no-store`.
 */
import { Router, type Request, type Response } from 'express'
import type {
  HTTPAdapter,
  HTTPResponseInstructions,
  x402HTTPResourceServer,
  FacilitatorClient,
} from '@x402/core/server'
import { decodePaymentSignatureHeader } from '@x402/core/http'
import { createHttpFacilitator } from '../../billing/facilitator'
import type { BillingSettings } from '../../billing/settings'
import type { BillingStore } from '../../billing/store'
import { findSessionWallet, readSessionToken } from '../../billing/sign-in'
import {
  creditSettledPayment,
  normalizeKey,
  recordAuthorization,
  recordSettlement,
  type CreditRetryOptions,
} from '../../billing/pending-credit'
import type { AuthorizationKey, PendingCredit } from '../../billing/store'
import { TOP_UP_PATH, createTopUpServer, parseTopUpDollars } from '../../billing/top-up'
import { nextOnError } from '../utils'

/** What the billing router needs. The facilitator and the server factory are seams for tests. */
export type BillingRouterOptions = {
  getStore: () => Promise<BillingStore>
  settings: BillingSettings
  /** Builds the facilitator client. Defaults to the HTTP facilitator at `BILLING_FACILITATOR_URL`. */
  createFacilitator?: (url: string) => FacilitatorClient
  /** Builds the payment server. Defaults to `createTopUpServer`; a test may replace it. */
  createServer?: (input: { payTo: string; facilitator: FacilitatorClient }) => x402HTTPResourceServer
  /** Retry settings for the ledger write after a settlement. Tests shorten the wait. */
  creditRetry?: CreditRetryOptions
}

/**
 * Turns an Express request into the adapter x402 reads it through.
 *
 * @param req - The incoming request.
 */
export const adapterOf = (req: Request): HTTPAdapter => ({
  getHeader: (name) => req.get(name) ?? undefined,
  getMethod: () => req.method,
  getPath: () => TOP_UP_PATH,
  getUrl: () => `${req.protocol}://${req.get('host')}${req.originalUrl}`,
  getAcceptHeader: () => req.get('accept') ?? '',
  getUserAgent: () => req.get('user-agent') ?? '',
})

/**
 * Writes an x402 answer (a payment request or a settlement refusal) to the response.
 *
 * @param res - The response to write to.
 * @param response - The status, headers and body x402 produced.
 */
const sendInstructions = (res: Response, response: HTTPResponseInstructions): void => {
  res.status(response.status).set(response.headers).set('cache-control', 'no-store').json(response.body)
}

/** What x402 answers for one request, before any payment is verified. */
type ProcessResult = Awaited<ReturnType<x402HTTPResourceServer['processHTTPRequest']>>

/**
 * Answers a request that did not verify: the payment request, or a 500 when the route has no price.
 *
 * @param res - The response to write to.
 * @param result - What x402 answered for the request.
 */
const answerUnpaid = (res: Response, result: ProcessResult): void => {
  if (result.type === 'payment-error') {
    sendInstructions(res, result.response)
    return
  }
  res.status(500).set('cache-control', 'no-store').json({ error: 'top-up route has no price' })
}

/**
 * Decodes a payment signature header.
 *
 * @param header - The raw `payment-signature` header.
 * @returns The decoded payload, or null when the header is not a payment signature.
 */
const decodeOrNull = (header: string): ReturnType<typeof decodePaymentSignatureHeader> | null => {
  try {
    return decodePaymentSignatureHeader(header)
  } catch {
    return null
  }
}

/**
 * The authorisation a payment signature names. The signature is not trusted until the facilitator verifies it;
 * this only reads the key so a resend can be recognised before any verify or settle call.
 *
 * @param header - The raw `payment-signature` header.
 * @returns The key, or null when the header does not decode or the payload names no payer and nonce.
 */
const keyOfPaymentHeader = (header: string): AuthorizationKey | null => {
  const payload = decodeOrNull(header)
  if (payload === null) return null
  const authorization = (payload.payload as { authorization?: { from?: unknown; nonce?: unknown } }).authorization
  if (typeof authorization?.from !== 'string' || typeof authorization.nonce !== 'string') return null
  return normalizeKey({
    chain: payload.accepted.network,
    asset: payload.accepted.asset,
    payer: authorization.from,
    nonce: authorization.nonce,
  })
}

/** The fields a client needs to keep a payment's receipt. */
const receiptOf = (row: PendingCredit) => ({
  walletAddress: row.walletAddress,
  amountMicroDollars: row.amountMicroDollars,
  chain: row.chain,
  transactionHash: row.transactionHash,
})

/**
 * The answer to a resend of a payment already stored as `settled`, `credited` or `expired`. A `settled` payment
 * is credited here, without verify or settle. The caller must be the account the payment was made for.
 *
 * @param input - The store, the stored row, the caller's wallet and the retry settings.
 * @returns The status and body to send.
 */
const answerStoredPayment = async (input: {
  store: BillingStore
  existing: PendingCredit
  walletAddress: string
  retry?: CreditRetryOptions
}): Promise<{ status: number; body: object }> => {
  const { existing } = input
  if (existing.walletAddress !== input.walletAddress) {
    return { status: 409, body: { error: 'payment belongs to another account' } }
  }
  if (existing.status === 'expired') return { status: 409, body: { error: 'payment authorisation expired' } }
  if (existing.status === 'credited') return { status: 200, body: { credited: false, ...receiptOf(existing) } }
  const outcome = await creditSettledPayment({ store: input.store, key: existing, now: new Date(), retry: input.retry })
  if (outcome === 'unwritten') {
    return {
      status: 500,
      body: {
        error: 'payment settled but the credit is not written yet; keep the transaction hash',
        ...receiptOf(existing),
      },
    }
  }
  return { status: 200, body: { credited: outcome === 'credited', ...receiptOf(existing) } }
}

/**
 * Builds the `/billing` router.
 *
 * @param options - The store, the billing settings, and the test seams.
 * @returns An Express router to mount at `/billing`.
 */
export const createBillingRouter = (options: BillingRouterOptions): Router => {
  const router = Router()

  // Public: what the dashboard needs to show prices and whether top-ups are on.
  router.get('/status', (_req, res) => {
    const { settings } = options
    res.set('cache-control', 'no-store').json({
      enabled: settings.payTo !== null,
      network: { chainId: settings.paymentChainId, name: settings.network },
      dollarsPerCredit: settings.dollarsPerCredit,
      slotMonthlyDollars: settings.slotMonthlyDollars,
      slotItemCap: settings.slotItemCap,
      slotByteCap: settings.slotByteCap,
    })
  })
  const createFacilitator =
    options.createFacilitator ??
    ((url: string) => createHttpFacilitator({ url, bearerKey: options.settings.facilitatorKey }))
  let serverReady: Promise<x402HTTPResourceServer> | undefined

  /** The payment server, built and initialised once. A failed start is retried on the next request. */
  const paymentServer = (payTo: string): Promise<x402HTTPResourceServer> => {
    serverReady ??= (async () => {
      const facilitator = createFacilitator(options.settings.facilitatorUrl as string)
      const server = options.createServer
        ? options.createServer({ payTo, facilitator })
        : createTopUpServer({ settings: options.settings, payTo, facilitator })
      await server.initialize()
      return server
    })()
    serverReady.catch(() => {
      serverReady = undefined
    })
    return serverReady
  }

  router.post(
    '/top-up',
    nextOnError(async (req: Request, res: Response) => {
      const payTo = options.settings.payTo
      if (payTo === null) {
        res.status(503).set('cache-control', 'no-store').json({ error: 'billing is off' })
        return
      }
      const dollars = parseTopUpDollars(String(req.query.amount ?? ''))
      if (dollars === null) {
        res.status(400).set('cache-control', 'no-store').json({ error: 'amount must be whole cents from 1 to 1000' })
        return
      }
      const store = await options.getStore()
      const walletAddress = await findSessionWallet({
        store,
        token: readSessionToken(req.headers.cookie),
        now: new Date(),
      })
      if (walletAddress === null) {
        res.status(401).set('cache-control', 'no-store').json({ error: 'not signed in' })
        return
      }
      let httpServer: x402HTTPResourceServer
      try {
        httpServer = await paymentServer(payTo)
      } catch {
        res.status(503).set('cache-control', 'no-store').json({ error: 'payment service unavailable' })
        return
      }
      const paymentHeader = req.get('payment-signature')
      const key = paymentHeader === undefined ? null : keyOfPaymentHeader(paymentHeader)
      if (paymentHeader !== undefined && key === null) {
        res.status(400).set('cache-control', 'no-store').json({ error: 'payment has no authorization' })
        return
      }
      const existing = key === null ? null : await store.findPendingCredit(key)
      const stored =
        existing !== null && existing.status !== 'pending'
          ? await answerStoredPayment({ store, existing, walletAddress, retry: options.creditRetry })
          : null
      if (stored !== null) {
        res.status(stored.status).set('cache-control', 'no-store').json(stored.body)
        return
      }
      const context = {
        adapter: adapterOf(req),
        path: TOP_UP_PATH,
        method: req.method,
        paymentHeader,
      }
      const result = await httpServer.processHTTPRequest(context)
      // Without a signature nothing can verify, so the request is answered as the challenge.
      if (key === null || result.type !== 'payment-verified') {
        answerUnpaid(res, result)
        return
      }
      // USDC has six decimals, so its atomic amount is already micro-dollars.
      const amountMicroDollars = Number(result.paymentRequirements.amount)
      const recorded = await recordAuthorization({
        store,
        row: { ...key, walletAddress, amountMicroDollars },
        retry: options.creditRetry,
      })
      if (!recorded) {
        res.status(503).set('cache-control', 'no-store').json({ error: 'payment not made: nothing was charged' })
        return
      }
      const settled = await httpServer.processSettlement(
        result.paymentPayload,
        result.paymentRequirements,
        result.declaredExtensions,
        { request: context },
        undefined,
        result.beforeHandlerSettlement,
      )
      if (!settled.success) {
        sendInstructions(res, settled.response)
        return
      }
      res.set(settled.headers).set('cache-control', 'no-store')
      const receipt = { walletAddress, amountMicroDollars, chain: key.chain, transactionHash: settled.transaction }
      const marked = await recordSettlement({
        store,
        key,
        transactionHash: settled.transaction,
        retry: options.creditRetry,
      })
      const outcome = marked
        ? await creditSettledPayment({ store, key, now: new Date(), retry: options.creditRetry })
        : 'unwritten'
      if (outcome === 'unwritten') {
        // The customer was charged, so the answer carries the receipt. The admin command resolves the row.
        res
          .status(500)
          .json({ error: 'payment settled but the credit is not written yet; keep the transaction hash', ...receipt })
        return
      }
      res.json({ credited: outcome === 'credited', ...receipt })
    }),
  )

  return router
}
