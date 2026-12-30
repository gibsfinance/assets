import { describe, expect, it } from 'vitest'
import { PAYMENT_NETWORKS, readBillingSettings } from './settings'
import { SIGN_IN_CHAIN_IDS } from './sign-in'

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
      facilitatorKey: null,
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
    expect(() => readBillingSettings({ BILLING_NETWORK: 'dogecoin' })).toThrow('BILLING_NETWORK must be one of')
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

describe('readBillingSettings payment networks', () => {
  it.each([
    ['ethereum', 1],
    ['base', 8453],
    ['base-sepolia', 84532],
    ['polygon', 137],
    ['arbitrum', 42161],
    ['world', 480],
    ['world-sepolia', 4801],
    ['monad', 143],
  ])('accepts %s by name and by its CAIP-2 id', (name, chainId) => {
    const env = { BILLING_NETWORK: name, BILLING_FACILITATOR_URL: 'https://facilitator.example' }
    expect(readBillingSettings(env).paymentChainId).toBe(chainId)
    expect(readBillingSettings({ ...env, BILLING_NETWORK: `eip155:${chainId}` })).toMatchObject({
      network: name,
      paymentChainId: chainId,
    })
  })

  it('lists the eight networks the checklist names with an EIP-3009 USD Coin', () => {
    expect(
      Object.values(PAYMENT_NETWORKS)
        .map((network) => network.chainId)
        .sort((a, b) => a - b),
    ).toEqual([1, 137, 143, 480, 4801, 8453, 42161, 84532])
  })

  it('refuses PulseChain and BNB Chain by name, with the reason, in name and CAIP-2 form', () => {
    for (const value of ['pulsechain', 'pulsechain-testnet', 'bnb', 'eip155:369', 'eip155:943', 'eip155:56']) {
      expect(() => readBillingSettings({ BILLING_NETWORK: value })).toThrow(
        `BILLING_NETWORK ${value} is not supported yet: it needs Permit2 and a strict token list`,
      )
    }
  })

  it('refuses an unknown CAIP-2 id with the list of accepted networks', () => {
    expect(() => readBillingSettings({ BILLING_NETWORK: 'eip155:999999' })).toThrow('or the CAIP-2 id of one of them')
  })

  it('reads the facilitator bearer value from the environment, trimmed, and null when unset or blank', () => {
    expect(readBillingSettings({ BILLING_FACILITATOR_KEY: '  test-value  ' }).facilitatorKey).toBe('test-value')
    expect(readBillingSettings({ BILLING_FACILITATOR_KEY: '   ' }).facilitatorKey).toBeNull()
    expect(readBillingSettings({}).facilitatorKey).toBeNull()
  })

  it('signs in with a wallet on every network a top-up can be paid on', () => {
    for (const network of Object.values(PAYMENT_NETWORKS)) {
      expect(SIGN_IN_CHAIN_IDS).toContain(network.chainId)
    }
  })
})
