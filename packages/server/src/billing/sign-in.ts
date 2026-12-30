/**
 * @module billing/sign-in
 * Sign-In with Ethereum (EIP-4361). The server issues a one-time nonce, checks that a signed message names
 * this host, this chain, that nonce, and a time that has not passed, and that the wallet signed it. Then it
 * opens a session. The session token is random; only its SHA-256 is stored.
 */
import { createHash, randomBytes } from 'node:crypto'
import { verifyMessage, type Hex } from 'viem'
import { parseSiweMessage, validateSiweMessage } from 'viem/siwe'
import type { BillingStore } from './store'
import { PAYMENT_NETWORKS } from './settings'

/** How long a sign-in nonce stays usable. */
export const SIGN_IN_NONCE_LIFETIME_MS = 5 * 60 * 1000
/** How long a session lasts before the wallet must sign in again. */
export const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000
/** Name of the session cookie. */
export const SESSION_COOKIE_NAME = 'gib_session'

/** Chains a sign-in message may name: Ethereum, Base, Base Sepolia, and PulseChain. A wallet signs the same text on any of them. */
export const SIGN_IN_CHAIN_IDS: readonly number[] = [
  ...new Set([1, 369, ...Object.values(PAYMENT_NETWORKS).map((network) => network.chainId)]),
]

/** The outcome of checking a signed message. Every refusal looks the same to the caller on purpose. */
export type SignInOutcome = { ok: true; walletAddress: string } | { ok: false }

/**
 * Issues a one-time nonce and stores it.
 *
 * @param input.store - Where the nonce is kept.
 * @param input.now - The current time.
 * @returns The nonce and the time it stops being usable.
 */
export const issueSignInNonce = async (input: { store: BillingStore; now: Date }) => {
  // viem's generateSiweNonce uses Math.random, which an attacker can predict. Node's CSPRNG is used instead.
  const nonce = randomBytes(16).toString('hex')
  const expiresAt = new Date(input.now.getTime() + SIGN_IN_NONCE_LIFETIME_MS)
  await input.store.saveNonce({ nonce, expiresAt })
  return { nonce, expiresAt }
}

/**
 * Checks a signed sign-in message. Every check that needs no storage runs first (fields, chain, expiry, and
 * the signature), so a bad request cannot use up a nonce. The nonce is consumed last, just before the account
 * is created, so a message can be accepted only once even if it is sent twice at the same moment. Each later
 * check is a refusal, not an error.
 *
 * @param input.store - Where nonces and accounts are kept.
 * @param input.message - The EIP-4361 text the wallet signed.
 * @param input.signature - The wallet's signature over that text.
 * @param input.domain - The host name the message must name.
 * @param input.chainIds - The chains the message may name.
 * @param input.now - The current time, for the expiry check.
 * @returns The wallet address (lower case) when every check passes, otherwise a refusal.
 */
export const verifySignIn = async (input: {
  store: BillingStore
  message: string
  signature: string
  domain: string
  chainIds: readonly number[]
  now: Date
}): Promise<SignInOutcome> => {
  const parsed = parseSiweMessage(input.message)
  if (!parsed.address || !parsed.nonce) return { ok: false }
  const fieldsValid = validateSiweMessage({
    message: parsed,
    domain: input.domain,
    nonce: parsed.nonce,
    time: input.now,
  })
  if (!fieldsValid || !input.chainIds.includes(Number(parsed.chainId))) return { ok: false }
  const signed = await isSignedBy({ address: parsed.address, message: input.message, signature: input.signature })
  if (!signed) return { ok: false }
  const consumed = await input.store.consumeNonce({ nonce: parsed.nonce, now: input.now })
  if (!consumed) return { ok: false }
  const walletAddress = parsed.address.toLowerCase()
  await input.store.ensureAccount(walletAddress)
  return { ok: true, walletAddress }
}

/** True when the signature was made by the address. A malformed signature is a refusal, not a crash. */
const isSignedBy = async (input: { address: string; message: string; signature: string }): Promise<boolean> => {
  try {
    return await verifyMessage({
      address: input.address as Hex,
      message: input.message,
      signature: input.signature as Hex,
    })
  } catch {
    return false
  }
}

/** The SHA-256 of a session token, in hex. This is what the database stores. */
export const hashSessionToken = (token: string): string => createHash('sha256').update(token).digest('hex')

/**
 * Opens a session for a wallet and returns its token. The token is shown to the browser once, in a cookie.
 *
 * @param input.store - Where the session is kept.
 * @param input.walletAddress - The account the session belongs to.
 * @param input.now - The current time.
 * @returns The token and the time it expires.
 */
export const createSession = async (input: { store: BillingStore; walletAddress: string; now: Date }) => {
  const token = randomBytes(32).toString('base64url')
  const expiresAt = new Date(input.now.getTime() + SESSION_LIFETIME_MS)
  await input.store.insertSession({ tokenHash: hashSessionToken(token), walletAddress: input.walletAddress, expiresAt })
  return { token, expiresAt }
}

/**
 * The wallet a session token belongs to, or null when the token is missing, unknown, or expired.
 *
 * @param input.store - Where sessions are kept.
 * @param input.token - The token from the browser's cookie, or undefined when there is none.
 * @param input.now - The current time.
 */
export const findSessionWallet = async (input: { store: BillingStore; token: string | undefined; now: Date }) => {
  if (!input.token) return null
  return input.store.findSessionWallet({ tokenHash: hashSessionToken(input.token), now: input.now })
}

/**
 * Reads the session token out of a `Cookie` request header.
 *
 * @param header - The raw `Cookie` header, or undefined.
 * @returns The session token, or undefined when the cookie is absent.
 */
export const readSessionToken = (header: string | undefined): string | undefined => {
  const prefix = `${SESSION_COOKIE_NAME}=`
  const pair = header
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix))
  return pair?.slice(prefix.length) || undefined
}

/**
 * The `Set-Cookie` value that holds a session. HttpOnly keeps scripts from reading it, Secure keeps it to
 * HTTPS, and SameSite=Lax stops it being sent on cross-site posts.
 *
 * @param input.token - The session token, or an empty string to clear the cookie.
 * @param input.maxAgeSeconds - Lifetime in seconds; 0 clears the cookie.
 */
export const sessionCookieHeader = (input: { token: string; maxAgeSeconds: number }): string =>
  `${SESSION_COOKIE_NAME}=${input.token}; Path=/; Max-Age=${input.maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`
