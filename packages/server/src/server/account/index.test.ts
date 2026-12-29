import express from 'express'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { createSiweMessage } from 'viem/siwe'
import { createMemoryBillingStore } from '../../billing/__testing__/memory-store'
import { SIGN_IN_CHAIN_IDS } from '../../billing/sign-in'
import type { BillingSettings } from '../../billing/settings'
import { createAccountRouter } from '.'

const DOMAIN = 'gib.test'
const CHAIN_ID = 84532
const NOW = new Date('2026-12-27T12:00:00.000Z')

const settings: BillingSettings = {
  signInDomain: DOMAIN,
  network: 'base-sepolia',
  paymentChainId: CHAIN_ID,
  payTo: null,
  facilitatorUrl: null,
  facilitatorKey: null,
  dollarsPerCredit: 1,
  slotMonthlyDollars: 10,
  slotItemCap: 10_000,
  slotByteCap: 1024,
  graceDays: 7,
}

/** An app with the account router mounted, backed by one in-memory store and a fixed clock. */
const buildApp = () => {
  const store = createMemoryBillingStore()
  const app = express()
  app.use(express.json())
  app.use('/account', createAccountRouter({ getStore: async () => store, settings }))
  return { app, store }
}

/** Signs in as the given wallet and returns the session cookie the server set. */
const signIn = async (app: express.Express, wallet: ReturnType<typeof privateKeyToAccount>): Promise<string> => {
  const nonceResponse = await request(app).get('/account/nonce')
  const message = createSiweMessage({
    address: wallet.address,
    chainId: CHAIN_ID,
    domain: DOMAIN,
    nonce: nonceResponse.body.nonce,
    uri: `https://${DOMAIN}`,
    version: '1',
    issuedAt: NOW,
  })
  const signature = await wallet.signMessage({ message })
  const response = await request(app).post('/account/sign-in').send({ message, signature })
  expect(response.status).toBe(200)
  const cookie = response.headers['set-cookie'][0] as string
  return cookie.split(';')[0] as string
}

describe('GET /account/nonce', () => {
  it('issues a nonce with the domain and chain the message must name', async () => {
    const { app } = buildApp()
    const response = await request(app).get('/account/nonce')
    expect(response.status).toBe(200)
    expect(response.body.nonce).toMatch(/^[a-zA-Z0-9]{8,}$/)
    expect(response.body.domain).toBe(DOMAIN)
    expect(response.body.chainIds).toEqual(SIGN_IN_CHAIN_IDS)
    expect(response.headers['cache-control']).toBe('no-store')
  })
})

describe('POST /account/sign-in', () => {
  it('answers 400 when the message or signature is missing', async () => {
    const { app } = buildApp()
    const response = await request(app).post('/account/sign-in').send({ message: 'x' })
    expect(response.status).toBe(400)
  })

  it('answers 400 when the request has no body at all', async () => {
    const { app } = buildApp()
    const response = await request(app).post('/account/sign-in')
    expect(response.status).toBe(400)
  })

  it('answers 401 for a replayed message, and sets no cookie', async () => {
    const { app } = buildApp()
    const wallet = privateKeyToAccount(generatePrivateKey())
    const nonceResponse = await request(app).get('/account/nonce')
    const message = createSiweMessage({
      address: wallet.address,
      chainId: CHAIN_ID,
      domain: DOMAIN,
      nonce: nonceResponse.body.nonce,
      uri: `https://${DOMAIN}`,
      version: '1',
      issuedAt: NOW,
    })
    const signature = await wallet.signMessage({ message })
    const first = await request(app).post('/account/sign-in').send({ message, signature })
    const replay = await request(app).post('/account/sign-in').send({ message, signature })
    expect(first.status).toBe(200)
    expect(replay.status).toBe(401)
    expect(replay.headers['set-cookie']).toBeUndefined()
  })
})

describe('GET /account/session', () => {
  it('answers 401 without a session, and the wallet with one', async () => {
    const { app } = buildApp()
    expect((await request(app).get('/account/session')).status).toBe(401)
    const wallet = privateKeyToAccount(generatePrivateKey())
    const cookie = await signIn(app, wallet)
    const response = await request(app).get('/account/session').set('Cookie', cookie)
    expect(response.body).toEqual({ walletAddress: wallet.address.toLowerCase() })
  })

  it('answers 401 with an unknown session cookie', async () => {
    const { app } = buildApp()
    const response = await request(app).get('/account/session').set('Cookie', 'gib_session=made-up')
    expect(response.status).toBe(401)
  })
})

describe('POST /account/sign-out', () => {
  it('deletes the session, so the same cookie no longer signs in', async () => {
    const { app, store } = buildApp()
    const cookie = await signIn(app, privateKeyToAccount(generatePrivateKey()))
    expect(store.sessions.size).toBe(1)
    const response = await request(app).post('/account/sign-out').set('Cookie', cookie)
    expect(response.status).toBe(200)
    expect(response.headers['set-cookie'][0]).toContain('Max-Age=0')
    expect(store.sessions.size).toBe(0)
    expect((await request(app).get('/account/session').set('Cookie', cookie)).status).toBe(401)
  })

  it('clears the cookie even when no session was sent', async () => {
    const { app } = buildApp()
    const response = await request(app).post('/account/sign-out')
    expect(response.status).toBe(200)
    expect(response.headers['set-cookie'][0]).toContain('Max-Age=0')
  })
})

describe('GET /account/ledger', () => {
  it('answers 401 without a session', async () => {
    const { app } = buildApp()
    expect((await request(app).get('/account/ledger')).status).toBe(401)
  })

  it('shows the balance and rows of the signed-in account only', async () => {
    const { app, store } = buildApp()
    const owner = privateKeyToAccount(generatePrivateKey())
    const other = privateKeyToAccount(generatePrivateKey())
    const ownerCookie = await signIn(app, owner)
    await signIn(app, other)
    await store.insertLedgerRow({
      walletAddress: other.address.toLowerCase(),
      kind: 'top-up',
      amountMicroDollars: 9_000_000,
      chain: 'eip155:84532',
      transactionHash: '0xother',
    })
    await store.insertLedgerRow({
      walletAddress: owner.address.toLowerCase(),
      kind: 'top-up',
      amountMicroDollars: 5_000_000,
      chain: 'eip155:84532',
      transactionHash: '0xowner',
    })
    const response = await request(app).get('/account/ledger').set('Cookie', ownerCookie)
    expect(response.status).toBe(200)
    expect(response.body.balanceMicroDollars).toBe(5_000_000)
    expect(response.body.rows).toHaveLength(1)
    expect(response.body.rows[0]).toMatchObject({ transactionHash: '0xowner', amountMicroDollars: 5_000_000 })
    expect(JSON.stringify(response.body)).not.toContain('0xother')
  })
})
