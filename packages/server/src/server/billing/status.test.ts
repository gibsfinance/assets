import express from 'express'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import type { BillingSettings } from '../../billing/settings'
import { createBillingRouter } from '.'

const settings: BillingSettings = {
  signInDomain: 'gib.test',
  network: 'base',
  paymentChainId: 8453,
  payTo: '0x00000000000000000000000000000000000000f1',
  facilitatorUrl: 'https://facilitator.test',
  facilitatorKey: null,
  dollarsPerCredit: 1,
  slotMonthlyDollars: 10,
  slotItemCap: 10_000,
  slotByteCap: 1024,
  graceDays: 7,
}

const buildApp = (override: Partial<BillingSettings>) => {
  const app = express()
  app.use(express.json())
  app.use(
    '/billing',
    createBillingRouter({ getStore: async () => ({}) as never, settings: { ...settings, ...override } }),
  )
  return app
}

describe('GET /billing/status', () => {
  it('answers the public prices and network, and says top-ups are on when a pay-to address is set', async () => {
    const response = await request(buildApp({})).get('/billing/status')
    expect(response.status).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    expect(response.body).toEqual({
      enabled: true,
      network: { chainId: 8453, name: 'base' },
      dollarsPerCredit: 1,
      slotMonthlyDollars: 10,
      slotItemCap: 10_000,
      slotByteCap: 1024,
    })
  })

  it('says top-ups are off when there is no pay-to address', async () => {
    const response = await request(buildApp({ payTo: null, facilitatorUrl: null })).get('/billing/status')
    expect(response.body.enabled).toBe(false)
  })
})
