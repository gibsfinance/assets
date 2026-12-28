/**
 * @module server/account/session-wallet
 * The signed-in wallet for one request. Shared by every `/account` route that needs a session.
 */
import type { Response } from 'express'
import { findSessionWallet, readSessionToken } from '../../billing/sign-in'
import type { BillingStore } from '../../billing/store'

/**
 * The wallet of the session cookie, or null after a 401 has been sent.
 *
 * @param getStore Opens the billing store.
 * @param cookieHeader The request's cookie header.
 * @param res The response, used to send the 401.
 * @returns The signed-in wallet address, or null.
 */
export const requireSignedInWallet = async (
  getStore: () => Promise<BillingStore>,
  cookieHeader: string | undefined,
  res: Response,
): Promise<string | null> => {
  const store = await getStore()
  const walletAddress = await findSessionWallet({
    store,
    token: readSessionToken(cookieHeader),
    now: new Date(),
  })
  if (walletAddress === null) {
    res.status(401).set('cache-control', 'no-store').json({ error: 'not signed in' })
    return null
  }
  return walletAddress
}
