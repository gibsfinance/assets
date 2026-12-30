import { describe, expect, it } from 'vitest'
import { caipNetworkOf, parseTopUpDollars, priceForTopUp } from './top-up'
import { PAYMENT_NETWORKS } from './settings'

const BASE_ASSET = PAYMENT_NETWORKS.base.asset

describe('parseTopUpDollars', () => {
  it('accepts whole cents from one dollar to the cap', () => {
    expect(parseTopUpDollars('1')).toBe(1)
    expect(parseTopUpDollars('12.5')).toBe(12.5)
    expect(parseTopUpDollars('1000')).toBe(1000)
  })

  it('refuses a missing amount, fractions of a cent, and amounts outside the range', () => {
    expect(parseTopUpDollars(undefined)).toBeNull()
    expect(parseTopUpDollars('0.99')).toBeNull()
    expect(parseTopUpDollars('1.001')).toBeNull()
    expect(parseTopUpDollars('1001')).toBeNull()
    expect(parseTopUpDollars('-5')).toBeNull()
    expect(parseTopUpDollars('5e2')).toBeNull()
  })
})

describe('priceForTopUp', () => {
  it('prices the amount named in the request URL', () => {
    expect(priceForTopUp('https://gib.show/billing/top-up?amount=5', BASE_ASSET)).toEqual({
      asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
      amount: '5000000',
      extra: { name: 'USD Coin', version: '2' },
    })
  })

  it('throws rather than price an amount the route did not check', () => {
    expect(() => priceForTopUp('https://gib.show/billing/top-up?amount=0', BASE_ASSET)).toThrow(RangeError)
    expect(() => priceForTopUp('https://gib.show/billing/top-up', BASE_ASSET)).toThrow(RangeError)
  })
})

describe('caipNetworkOf', () => {
  it('names an EVM chain the way x402 and the ledger write it', () => {
    expect(caipNetworkOf(84532)).toBe('eip155:84532')
  })
})
