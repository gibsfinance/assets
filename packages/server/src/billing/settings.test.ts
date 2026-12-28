import { describe, expect, it } from 'vitest'
import { readBillingSettings } from './settings'

const PAY_TO = '0x1111111111111111111111111111111111111111'

describe('readBillingSettings', () => {
  it('turns billing off, on Base Sepolia with placeholder prices, when nothing is set', () => {
    const settings = readBillingSettings({})
    expect(settings).toEqual({
      signInDomain: 'localhost:3456',
      network: 'base-sepolia',
      paymentChainId: 84532,
      payTo: null,
      facilitatorUrl: 'https://x402.org/facilitator',
      dollarsPerCredit: 1,
      slotMonthlyDollars: 10,
      slotItemCap: 10_000,
      slotByteCap: 1_073_741_824,
      graceDays: 7,
    })
  })

  it('takes the sign-in domain from the public root address', () => {
    expect(readBillingSettings({ ROOT_URI: 'https://gib.show' }).signInDomain).toBe('gib.show')
  })

  it('reads the pay-to address and the price settings', () => {
    const settings = readBillingSettings({
      BILLING_PAY_TO: PAY_TO,
      BILLING_DOLLARS_PER_CREDIT: '2.5',
      BILLING_SLOT_MONTHLY_DOLLARS: '20',
      BILLING_SLOT_ITEM_CAP: '500',
      BILLING_SLOT_BYTE_CAP: '1024',
    })
    expect(settings.payTo).toBe(PAY_TO)
    expect(settings.dollarsPerCredit).toBe(2.5)
    expect(settings.slotMonthlyDollars).toBe(20)
    expect(settings.slotItemCap).toBe(500)
    expect(settings.slotByteCap).toBe(1024)
  })

  it('moves to Base mainnet only when asked, and then needs a facilitator address', () => {
    expect(() => readBillingSettings({ BILLING_NETWORK: 'base', BILLING_PAY_TO: PAY_TO })).toThrow(
      'BILLING_FACILITATOR_URL is required on base',
    )
    const settings = readBillingSettings({
      BILLING_NETWORK: 'base',
      BILLING_PAY_TO: PAY_TO,
      BILLING_FACILITATOR_URL: 'https://facilitator.example',
    })
    expect(settings.paymentChainId).toBe(8453)
    expect(settings.facilitatorUrl).toBe('https://facilitator.example')
  })

  it('allows Base mainnet with billing off and no facilitator address', () => {
    expect(readBillingSettings({ BILLING_NETWORK: 'base' }).facilitatorUrl).toBeNull()
  })

  it('refuses an unknown network by name', () => {
    expect(() => readBillingSettings({ BILLING_NETWORK: 'pulsechain' })).toThrow('BILLING_NETWORK must be')
  })

  it('refuses a pay-to address that is not an EVM address, by name', () => {
    expect(() => readBillingSettings({ BILLING_PAY_TO: '0x1234' })).toThrow('BILLING_PAY_TO must be an EVM address')
  })

  it('falls back to the default for a price that is not positive or not whole where a whole number is needed', () => {
    const settings = readBillingSettings({
      BILLING_DOLLARS_PER_CREDIT: '-1',
      BILLING_SLOT_MONTHLY_DOLLARS: 'free',
      BILLING_SLOT_ITEM_CAP: '2.5',
      BILLING_SLOT_BYTE_CAP: '0',
    })
    expect(settings.dollarsPerCredit).toBe(1)
    expect(settings.slotMonthlyDollars).toBe(10)
    expect(settings.slotItemCap).toBe(10_000)
    expect(settings.slotByteCap).toBe(1_073_741_824)
  })
})
