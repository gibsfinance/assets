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
import { HTTPFacilitatorClient } from '@x402/core/server'
import type { BillingSettings } from '../../billing/settings'
import type { BillingStore } from '../../billing/store'
import { findSessionWallet, readSessionToken } from '../../billing/sign-in'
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
}

/**
 * Turns an Express request into the adapter x402 reads it through.
 *
 * @param req - The incoming request.
 */
const adapterOf = (req: Request): HTTPAdapter => ({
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

/**
 * Builds the `/billing` router.
 *
 * @param options - The store, the billing settings, and the test seams.
 * @returns An Express router to mount at `/billing`.
 */
export const createBillingRouter = (options: BillingRouterOptions): Router => {
  const router = Router()
  const createFacilitator =
    options.createFacilitator ?? ((url: string) => new HTTPFacilitatorClient({ url }) as FacilitatorClient)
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
      const context = {
        adapter: adapterOf(req),
        path: TOP_UP_PATH,
        method: req.method,
        paymentHeader: req.get('payment-signature'),
      }
      const result = await httpServer.processHTTPRequest(context)
      if (result.type === 'no-payment-required') {
        res.status(500).set('cache-control', 'no-store').json({ error: 'top-up route has no price' })
        return
      }
      if (result.type === 'payment-error') {
        sendInstructions(res, result.response)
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
      // USDC has six decimals, so its atomic amount is already micro-dollars.
      const amountMicroDollars = Number(result.paymentRequirements.amount)
      const credited = await store.insertLedgerRow({
        walletAddress,
        kind: 'top-up',
        amountMicroDollars,
        chain: settled.network,
        transactionHash: settled.transaction,
      })
      res.set(settled.headers).set('cache-control', 'no-store').json({
        credited,
        amountMicroDollars,
        chain: settled.network,
        transactionHash: settled.transaction,
      })
    }),
  )

  return router
}
