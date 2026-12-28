/**
 * @module account/account-api
 * Requests to the `/account` and `/billing` routes, and the errors they raise. Every request sends the
 * session cookie that the same origin holds.
 */
import { getApiUrl } from '../utils'

/** The wallet a session belongs to. */
export type AccountSession = { walletAddress: string }

/** One ledger row. Amounts are whole micro-dollars; charges are negative. */
export type LedgerRow = {
  kind: string
  amountMicroDollars: number
  chain: string | null
  transactionHash: string | null
  createdAt: string
}

/** The signed-in account's balance and its rows, newest first. */
export type Ledger = { walletAddress: string; balanceMicroDollars: number; rows: LedgerRow[] }

/** What a sign-in message must name: the nonce, the host, and the chains the message may use. */
export type SignInNonce = { nonce: string; expiresAt: string; domain: string; chainIds: number[] }

/** What a settled top-up answers with. `credited` is false when the payment was already counted. */
export type TopUpResult = { credited: boolean; amountMicroDollars: number; chain: string; transactionHash: string }

/** The outcome of a top-up: billing is off on the server, or the payment settled. */
export type TopUpOutcome = { kind: 'billing-off' } | ({ kind: 'paid' } & TopUpResult)

/** The server answered with a status the page cannot use. */
export class RequestFailure extends Error {
  readonly status: number

  /** @param status - The HTTP status the server answered with. */
  constructor(status: number) {
    super(`request failed with status ${status}`)
    this.name = 'RequestFailure'
    this.status = status
  }
}

/** No wallet is injected into this browser, so nothing can sign. */
export class WalletMissingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WalletMissingError'
  }
}

/**
 * Sends a request to the interface's API root with the session cookie.
 *
 * @param path - The route path, such as `/account/session`.
 * @param init - Method, headers and body.
 * @returns The raw response, whatever its status.
 */
const send = (path: string, init?: RequestInit): Promise<Response> =>
  fetch(getApiUrl(path), { credentials: 'same-origin', ...init })

/**
 * Reads a successful JSON answer, or throws with the status when the answer is not a success.
 *
 * @param response - The answer to read.
 */
const readJson = async <Body>(response: Response): Promise<Body> => {
  if (!response.ok) throw new RequestFailure(response.status)
  return (await response.json()) as Body
}

/**
 * Reads a route where a 401 means "not signed in" and is an ordinary answer, not a failure.
 *
 * @param path - The route path.
 * @returns The body, or null when the session is missing.
 */
const readWhenSignedIn = async <Body>(path: string): Promise<Body | null> => {
  const response = await send(path)
  return response.status === 401 ? null : readJson<Body>(response)
}

/** The current session, or null when no wallet is signed in. */
export const fetchSession = (): Promise<AccountSession | null> => readWhenSignedIn<AccountSession>('/account/session')

/** The balance and ledger rows, or null when no wallet is signed in. */
export const fetchLedger = (): Promise<Ledger | null> => readWhenSignedIn<Ledger>('/account/ledger')

/** A fresh sign-in nonce. */
export const fetchSignInNonce = async (): Promise<SignInNonce> => readJson<SignInNonce>(await send('/account/nonce'))

/**
 * Sends a signed sign-in message. The server answers 401 for any refused message, with no reason.
 *
 * @param input - The message text and its signature.
 * @returns The signed-in wallet.
 */
export const postSignIn = async (input: { message: string; signature: string }): Promise<AccountSession> =>
  readJson<AccountSession>(
    await send('/account/sign-in', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    }),
  )

/** Ends the session on the server and clears its cookie. */
export const postSignOut = async (): Promise<void> => {
  await readJson<unknown>(await send('/account/sign-out', { method: 'POST' }))
}

/**
 * Asks whether billing is on. The top-up route answers 503 before it reads the amount when billing is off,
 * and it stops at 400 for a request with no amount, before any payment is asked for. So nothing is paid.
 *
 * @returns False when the server answers 503, true for any other answer.
 */
export const probeBillingEnabled = async (): Promise<boolean> => {
  const response = await send('/billing/top-up', { method: 'POST' })
  if (response.status === 503) return false
  if (response.status === 400) return true
  throw new RequestFailure(response.status)
}

/**
 * Sends a top-up through a fetch that pays x402 challenges.
 *
 * @param fetchWithPayment - A fetch that answers a 402 by paying and retrying.
 * @param dollars - The amount in dollars, with at most two decimal places.
 * @returns Billing off, or the settled payment.
 */
export const requestTopUp = async (fetchWithPayment: typeof fetch, dollars: number): Promise<TopUpOutcome> => {
  const response = await fetchWithPayment(getApiUrl(`/billing/top-up?amount=${dollars.toFixed(2)}`), {
    method: 'POST',
    credentials: 'same-origin',
  })
  if (response.status === 503) return { kind: 'billing-off' }
  return { kind: 'paid', ...(await readJson<TopUpResult>(response)) }
}
