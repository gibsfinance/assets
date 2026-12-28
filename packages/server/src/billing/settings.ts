/**
 * @module billing/settings
 * Billing settings, read once at start-up (see `config.ts`). With `BILLING_PAY_TO` unset, billing is off:
 * the account routes still sign people in, and the top-up route answers 503.
 *
 * The price settings are placeholders. The owner sets the real prices; the docs say so. Nothing is charged
 * from them yet, because the daily charge job is a later phase.
 */

/** The networks a top-up can be paid on. `base-sepolia` is a test network: no real money moves on it. */
export type BillingNetwork = 'base-sepolia' | 'base'

/** Settings the billing code reads. Every money value is in dollars or whole units, as named. */
export type BillingSettings = {
  /** Host name the sign-in message must name, taken from the public root address. */
  signInDomain: string
  network: BillingNetwork
  /** The EVM chain id a top-up is paid on. Sign-in accepts its own list (`SIGN_IN_CHAIN_IDS`). */
  paymentChainId: number
  /** Wallet that receives top-ups. Null turns billing off. */
  payTo: string | null
  /** Facilitator address that settles x402 payments. Null when the network has no default and none is set. */
  facilitatorUrl: string | null
  /** Dollars of account credit per credit. PLACEHOLDER until the owner sets the price. */
  dollarsPerCredit: number
  /** Dollars a month for one pinned contract slot. PLACEHOLDER until the owner sets the price. */
  slotMonthlyDollars: number
  /** Most items one slot stores. PLACEHOLDER until the owner sets the cap. */
  slotItemCap: number
  /** Most bytes one slot stores. PLACEHOLDER until the owner sets the cap. */
  slotByteCap: number
  /** Days an account may stay at or below zero before its pins are released. */
  graceDays: number
}

type NetworkDetails = {
  chainId: number
  defaultFacilitatorUrl: string | null
}

const NETWORKS: Record<BillingNetwork, NetworkDetails> = {
  'base-sepolia': { chainId: 84532, defaultFacilitatorUrl: 'https://x402.org/facilitator' },
  base: { chainId: 8453, defaultFacilitatorUrl: null },
}

const DEFAULT_ROOT_URI = 'http://localhost:3456'
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/

/** Reads a setting as a positive number, falling back to `fallback` when it is unset or not positive. */
const readPositiveNumber = (text: string | undefined, fallback: number): number => {
  const value = Number(text)
  return Number.isFinite(value) && value > 0 ? value : fallback
}

/** Reads a setting as a positive whole number, falling back to `fallback` when it is unset or not whole. */
const readPositiveInteger = (text: string | undefined, fallback: number): number => {
  const value = readPositiveNumber(text, fallback)
  return Number.isInteger(value) ? value : fallback
}

/** Names the network a setting asks for, or throws with the setting's name. */
const readNetwork = (text: string | undefined): BillingNetwork => {
  const value = text?.trim() || 'base-sepolia'
  if (value === 'base-sepolia' || value === 'base') return value
  throw new Error('BILLING_NETWORK must be base-sepolia or base')
}

/**
 * Reads the billing settings from an environment object. It throws, naming the setting, when the pay-to
 * address is not an EVM address, or when billing is on and no facilitator address is known.
 *
 * @param env - The process environment, or a stand-in for tests.
 * @returns The settings the billing code uses.
 */
export const readBillingSettings = (env: NodeJS.ProcessEnv): BillingSettings => {
  const network = readNetwork(env.BILLING_NETWORK)
  const details = NETWORKS[network]
  const payTo = env.BILLING_PAY_TO?.trim() || null
  if (payTo !== null && !EVM_ADDRESS.test(payTo)) throw new Error('BILLING_PAY_TO must be an EVM address')
  const facilitatorUrl = env.BILLING_FACILITATOR_URL?.trim() || details.defaultFacilitatorUrl
  if (payTo !== null && facilitatorUrl === null) throw new Error('BILLING_FACILITATOR_URL is required on base')
  return {
    signInDomain: new URL(env.ROOT_URI || DEFAULT_ROOT_URI).host,
    network,
    paymentChainId: details.chainId,
    payTo,
    facilitatorUrl,
    dollarsPerCredit: readPositiveNumber(env.BILLING_DOLLARS_PER_CREDIT, 1),
    slotMonthlyDollars: readPositiveNumber(env.BILLING_SLOT_MONTHLY_DOLLARS, 10),
    slotItemCap: readPositiveInteger(env.BILLING_SLOT_ITEM_CAP, 10_000),
    slotByteCap: readPositiveInteger(env.BILLING_SLOT_BYTE_CAP, 1_073_741_824),
    graceDays: readPositiveInteger(env.BILLING_GRACE_DAYS, 7),
  }
}
