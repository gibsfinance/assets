import { describe, expect, it } from 'vitest'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { createSiweMessage } from 'viem/siwe'
import { createMemoryBillingStore } from './__testing__/memory-store'
import {
  SESSION_LIFETIME_MS,
  SIGN_IN_CHAIN_IDS,
  createSession,
  findSessionWallet,
  hashSessionToken,
  issueSignInNonce,
  readSessionToken,
  sessionCookieHeader,
  verifySignIn,
} from './sign-in'

const DOMAIN = 'gib.test'
const CHAIN_ID = 84532
const NOW = new Date('2026-12-27T12:00:00.000Z')
const wallet = privateKeyToAccount(generatePrivateKey())

/** Builds a signed sign-in message the way a wallet would, for the given nonce and options. */
const signedMessage = async (options: {
  nonce: string
  domain?: string
  chainId?: number
  issuedAt?: Date
  expirationTime?: Date
}) => {
  const message = createSiweMessage({
    address: wallet.address,
    chainId: options.chainId ?? CHAIN_ID,
    domain: options.domain ?? DOMAIN,
    nonce: options.nonce,
    uri: `https://${DOMAIN}`,
    version: '1',
    issuedAt: options.issuedAt ?? NOW,
    expirationTime: options.expirationTime,
  })
  const signature = await wallet.signMessage({ message })
  return { message, signature }
}

describe('issueSignInNonce', () => {
  it('stores a fresh nonce that expires five minutes after issue', async () => {
    const store = createMemoryBillingStore()
    const issued = await issueSignInNonce({ store, now: NOW })
    expect(store.nonces.get(issued.nonce)).toEqual(issued.expiresAt)
    expect(issued.expiresAt.getTime() - NOW.getTime()).toBe(5 * 60 * 1000)
  })

  it('issues a different nonce every time', async () => {
    const store = createMemoryBillingStore()
    const first = await issueSignInNonce({ store, now: NOW })
    const second = await issueSignInNonce({ store, now: NOW })
    expect(first.nonce).not.toBe(second.nonce)
  })

  it('draws the nonce from the cryptographic source, as 32 hex characters', async () => {
    const store = createMemoryBillingStore()
    const issued = await issueSignInNonce({ store, now: NOW })
    // viem's generateSiweNonce gives 12 alphanumeric characters from Math.random, so this shape rules it out.
    expect(issued.nonce).toMatch(/^[0-9a-f]{32}$/)
  })
})

describe('verifySignIn', () => {
  const signIn = async (
    options: Parameters<typeof signedMessage>[0] & { store: ReturnType<typeof createMemoryBillingStore>; now?: Date },
  ) => {
    const { message, signature } = await signedMessage(options)
    return verifySignIn({
      store: options.store,
      message,
      signature,
      domain: DOMAIN,
      chainIds: SIGN_IN_CHAIN_IDS,
      now: options.now ?? NOW,
    })
  }

  it('accepts a signed message and creates the account with a lower-case address', async () => {
    const store = createMemoryBillingStore()
    const { nonce } = await issueSignInNonce({ store, now: NOW })
    const outcome = await signIn({ store, nonce })
    expect(outcome).toEqual({ ok: true, walletAddress: wallet.address.toLowerCase() })
    expect(store.accounts.has(wallet.address.toLowerCase())).toBe(true)
  })

  it('accepts a sign-in on Ethereum, Base, Base Sepolia and PulseChain', async () => {
    for (const chainId of SIGN_IN_CHAIN_IDS) {
      const store = createMemoryBillingStore()
      const { nonce } = await issueSignInNonce({ store, now: NOW })
      expect(await signIn({ store, nonce, chainId })).toEqual({ ok: true, walletAddress: wallet.address.toLowerCase() })
    }
  })

  it('refuses a replayed message: the nonce works once', async () => {
    const store = createMemoryBillingStore()
    const { nonce } = await issueSignInNonce({ store, now: NOW })
    const { message, signature } = await signedMessage({ nonce })
    const first = await verifySignIn({
      store,
      message,
      signature,
      domain: DOMAIN,
      chainIds: SIGN_IN_CHAIN_IDS,
      now: NOW,
    })
    const replay = await verifySignIn({
      store,
      message,
      signature,
      domain: DOMAIN,
      chainIds: SIGN_IN_CHAIN_IDS,
      now: NOW,
    })
    expect(first.ok).toBe(true)
    expect(replay).toEqual({ ok: false })
  })

  it('refuses a nonce the server never issued', async () => {
    const store = createMemoryBillingStore()
    expect(await signIn({ store, nonce: 'neverissued1234' })).toEqual({ ok: false })
  })

  it('refuses an expired nonce', async () => {
    const store = createMemoryBillingStore()
    const { nonce } = await issueSignInNonce({ store, now: NOW })
    const later = new Date(NOW.getTime() + 5 * 60 * 1000)
    expect(await signIn({ store, nonce, now: later })).toEqual({ ok: false })
  })

  it('refuses a message for another host', async () => {
    const store = createMemoryBillingStore()
    const { nonce } = await issueSignInNonce({ store, now: NOW })
    expect(await signIn({ store, nonce, domain: 'evil.test' })).toEqual({ ok: false })
  })

  it('refuses a message for another chain', async () => {
    const store = createMemoryBillingStore()
    const { nonce } = await issueSignInNonce({ store, now: NOW })
    expect(await signIn({ store, nonce, chainId: 10 })).toEqual({ ok: false })
  })

  it('refuses a message whose expiry time has passed', async () => {
    const store = createMemoryBillingStore()
    const { nonce } = await issueSignInNonce({ store, now: NOW })
    const expirationTime = new Date(NOW.getTime() - 1000)
    expect(await signIn({ store, nonce, expirationTime, issuedAt: new Date(NOW.getTime() - 60_000) })).toEqual({
      ok: false,
    })
  })

  it('refuses a signature made by another wallet', async () => {
    const store = createMemoryBillingStore()
    const { nonce } = await issueSignInNonce({ store, now: NOW })
    const { message } = await signedMessage({ nonce })
    const other = privateKeyToAccount(generatePrivateKey())
    const signature = await other.signMessage({ message })
    const outcome = await verifySignIn({
      store,
      message,
      signature,
      domain: DOMAIN,
      chainIds: SIGN_IN_CHAIN_IDS,
      now: NOW,
    })
    expect(outcome).toEqual({ ok: false })
    expect(store.accounts.size).toBe(0)
  })

  it('refuses a malformed signature without throwing', async () => {
    const store = createMemoryBillingStore()
    const { nonce } = await issueSignInNonce({ store, now: NOW })
    const { message } = await signedMessage({ nonce })
    const outcome = await verifySignIn({
      store,
      message,
      signature: '0x1234',
      domain: DOMAIN,
      chainIds: SIGN_IN_CHAIN_IDS,
      now: NOW,
    })
    expect(outcome).toEqual({ ok: false })
  })

  it('leaves the nonce usable after a bad signature, so only a valid sign-in uses it up', async () => {
    const store = createMemoryBillingStore()
    const { nonce } = await issueSignInNonce({ store, now: NOW })
    const { message, signature } = await signedMessage({ nonce })
    const other = privateKeyToAccount(generatePrivateKey())
    const forged = await other.signMessage({ message })
    const refused = await verifySignIn({
      store,
      message,
      signature: forged,
      domain: DOMAIN,
      chainIds: SIGN_IN_CHAIN_IDS,
      now: NOW,
    })
    expect(refused).toEqual({ ok: false })
    expect(store.nonces.has(nonce)).toBe(true)
    const accepted = await verifySignIn({
      store,
      message,
      signature,
      domain: DOMAIN,
      chainIds: SIGN_IN_CHAIN_IDS,
      now: NOW,
    })
    expect(accepted).toEqual({ ok: true, walletAddress: wallet.address.toLowerCase() })
  })

  it('refuses text with no address or nonce', async () => {
    const store = createMemoryBillingStore()
    const outcome = await verifySignIn({
      store,
      message: 'not a sign-in message',
      signature: '0x00',
      domain: DOMAIN,
      chainIds: SIGN_IN_CHAIN_IDS,
      now: NOW,
    })
    expect(outcome).toEqual({ ok: false })
  })
})

describe('sessions', () => {
  it('stores only the hash of the token, and finds the wallet from the token', async () => {
    const store = createMemoryBillingStore()
    const session = await createSession({ store, walletAddress: '0xabc', now: NOW })
    expect(store.sessions.has(session.token)).toBe(false)
    expect(store.sessions.has(hashSessionToken(session.token))).toBe(true)
    expect(await findSessionWallet({ store, token: session.token, now: NOW })).toBe('0xabc')
    expect(session.expiresAt.getTime() - NOW.getTime()).toBe(SESSION_LIFETIME_MS)
  })

  it('finds no wallet for a missing, unknown or expired token', async () => {
    const store = createMemoryBillingStore()
    const session = await createSession({ store, walletAddress: '0xabc', now: NOW })
    const afterExpiry = new Date(session.expiresAt.getTime())
    expect(await findSessionWallet({ store, token: undefined, now: NOW })).toBeNull()
    expect(await findSessionWallet({ store, token: 'unknown', now: NOW })).toBeNull()
    expect(await findSessionWallet({ store, token: session.token, now: afterExpiry })).toBeNull()
  })

  it('reads the session token out of a cookie header among other cookies', () => {
    expect(readSessionToken('theme=dark; gib_session=abc.def; other=1')).toBe('abc.def')
    expect(readSessionToken('theme=dark')).toBeUndefined()
    expect(readSessionToken(undefined)).toBeUndefined()
    expect(readSessionToken('gib_session=')).toBeUndefined()
  })

  it('writes a cookie that is HttpOnly, Secure, SameSite=Lax', () => {
    const header = sessionCookieHeader({ token: 'tok', maxAgeSeconds: 60 })
    expect(header).toBe('gib_session=tok; Path=/; Max-Age=60; HttpOnly; Secure; SameSite=Lax')
    expect(sessionCookieHeader({ token: '', maxAgeSeconds: 0 })).toContain('Max-Age=0')
  })
})
