/**
 * @module server/account
 * The `/account` routes: sign-in with a wallet, the session, sign-out, and the credit ledger. Every answer
 * is `no-store`, because each one depends on the cookie that came with it.
 */
import { Router, type Response } from 'express'
import type { BillingSettings } from '../../billing/settings'
import type { BillingStore, LedgerRow } from '../../billing/store'
import {
  SESSION_LIFETIME_MS,
  createSession,
  findSessionWallet,
  hashSessionToken,
  issueSignInNonce,
  readSessionToken,
  sessionCookieHeader,
  SIGN_IN_CHAIN_IDS,
  verifySignIn,
} from '../../billing/sign-in'
import { nextOnError } from '../utils'

/** What the account router needs: where data lives and the billing settings. */
export type AccountRouterOptions = {
  getStore: () => Promise<BillingStore>
  settings: BillingSettings
}

/** The ledger as the account page reads it. Amounts are whole micro-dollars. */
const toLedgerJson = (row: LedgerRow) => ({
  id: row.id,
  kind: row.kind,
  amountMicroDollars: row.amountMicroDollars,
  chain: row.chain,
  transactionHash: row.transactionHash,
  createdAt: row.createdAt.toISOString(),
})

/**
 * Builds the `/account` router.
 *
 * @param options - The store and the billing settings.
 * @returns An Express router to mount at `/account`.
 */
export const createAccountRouter = (options: AccountRouterOptions): Router => {
  const router = Router()
  const now = (): Date => new Date()

  /** The signed-in wallet for this request, or null after a 401 has been sent. */
  const signedInWallet = async (cookieHeader: string | undefined, res: Response): Promise<string | null> => {
    const store = await options.getStore()
    const walletAddress = await findSessionWallet({
      store,
      token: readSessionToken(cookieHeader),
      now: now(),
    })
    if (walletAddress === null) {
      res.status(401).set('cache-control', 'no-store').json({ error: 'not signed in' })
      return null
    }
    return walletAddress
  }

  router.get(
    '/nonce',
    nextOnError(async (_req, res) => {
      const store = await options.getStore()
      const { nonce, expiresAt } = await issueSignInNonce({ store, now: now() })
      res.set('cache-control', 'no-store').json({
        nonce,
        expiresAt: expiresAt.toISOString(),
        domain: options.settings.signInDomain,
        chainIds: SIGN_IN_CHAIN_IDS,
      })
    }),
  )

  router.post(
    '/sign-in',
    nextOnError(async (req, res) => {
      const { message, signature } = (req.body ?? {}) as { message?: unknown; signature?: unknown }
      if (typeof message !== 'string' || typeof signature !== 'string') {
        res.status(400).set('cache-control', 'no-store').json({ error: 'message and signature are required' })
        return
      }
      const store = await options.getStore()
      const outcome = await verifySignIn({
        store,
        message,
        signature,
        domain: options.settings.signInDomain,
        chainIds: SIGN_IN_CHAIN_IDS,
        now: now(),
      })
      if (!outcome.ok) {
        res.status(401).set('cache-control', 'no-store').json({ error: 'sign-in refused' })
        return
      }
      const session = await createSession({ store, walletAddress: outcome.walletAddress, now: now() })
      res.append('Set-Cookie', sessionCookieHeader({ token: session.token, maxAgeSeconds: SESSION_LIFETIME_MS / 1000 }))
      res.set('cache-control', 'no-store').json({ walletAddress: outcome.walletAddress })
    }),
  )

  router.get(
    '/session',
    nextOnError(async (req, res) => {
      const walletAddress = await signedInWallet(req.headers.cookie, res)
      if (walletAddress === null) return
      res.set('cache-control', 'no-store').json({ walletAddress })
    }),
  )

  router.post(
    '/sign-out',
    nextOnError(async (req, res) => {
      const token = readSessionToken(req.headers.cookie)
      if (token !== undefined) {
        const store = await options.getStore()
        await store.deleteSession({ tokenHash: hashSessionToken(token) })
      }
      res.append('Set-Cookie', sessionCookieHeader({ token: '', maxAgeSeconds: 0 }))
      res.set('cache-control', 'no-store').json({ signedOut: true })
    }),
  )

  router.get(
    '/ledger',
    nextOnError(async (req, res) => {
      const walletAddress = await signedInWallet(req.headers.cookie, res)
      if (walletAddress === null) return
      const store = await options.getStore()
      const rows = await store.listLedgerRows({ walletAddress })
      const balanceMicroDollars = await store.sumLedger({ walletAddress })
      res.set('cache-control', 'no-store').json({ walletAddress, balanceMicroDollars, rows: rows.map(toLedgerJson) })
    }),
  )

  return router
}
