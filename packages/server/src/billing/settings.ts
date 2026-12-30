/**
 * @module billing/settings
 * Billing settings, read once at start-up (see `config.ts`). With `BILLING_PAY_TO` unset, billing is off:
 * the account routes still sign people in, and the top-up route answers 503.
 *
 * The price settings are placeholders. The owner sets the real prices; the docs say so. Nothing is charged
 * from them yet, because the daily charge job is a later phase.
 */

/**
 * The networks a top-up can be paid on. Each one has a USD Coin contract that signs with EIP-3009, so the
 * facilitator verifies and settles it without a Permit2 approval. Names are short; a CAIP-2 id (`eip155:8453`)
 * is accepted in their place.
 */
export type BillingNetworkName =
  'base-sepolia' | 'base' | 'ethereum' | 'polygon' | 'arbitrum' | 'world-sepolia' | 'world' | 'monad'

/** The USD Coin contract a top-up is paid in, and the EIP-712 domain its signatures use. */
export type PaymentAsset = {
  address: string
  domainName: string
  domainVersion: string
}

/** Settings the billing code reads. Every money value is in dollars or whole units, as named. */
export type BillingSettings = {
  /** Host name the sign-in message must name, taken from the public root address. */
  signInDomain: string
  network: BillingNetworkName
  /** The EVM chain id a top-up is paid on. Sign-in accepts its own list (`SIGN_IN_CHAIN_IDS`). */
  paymentChainId: number
  /** Wallet that receives top-ups. Null turns billing off. */
  payTo: string | null
  /** Facilitator address that settles x402 payments. Null when the network has no default and none is set. */
  facilitatorUrl: string | null
  /** Bearer key sent to the facilitator on every call. Environment only. Null sends no key. */
  facilitatorKey: string | null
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

/** A network a top-up can be paid on. */
export type PaymentNetwork = {
  chainId: number
  asset: PaymentAsset
  defaultFacilitatorUrl: string | null
}

/** Each USD Coin in the checklist (`docs/plans/x402-facilitator-checklist.md`, section 4) uses EIP-712 version 2. */
const usdCoin = (address: string, domainName: string): PaymentAsset => ({ address, domainName, domainVersion: '2' })

/** The networks a top-up may be paid on, with the verified USD Coin contract and its signing domain name. */
export const PAYMENT_NETWORKS: Readonly<Record<BillingNetworkName, PaymentNetwork>> = {
  'base-sepolia': {
    chainId: 84532,
    asset: usdCoin('0x036CbD53842c5426634e7929541eC2318f3dCF7e', 'USDC'),
    defaultFacilitatorUrl: 'https://x402.org/facilitator',
  },
  base: {
    chainId: 8453,
    asset: usdCoin('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 'USD Coin'),
    defaultFacilitatorUrl: null,
  },
  ethereum: {
    chainId: 1,
    asset: usdCoin('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 'USD Coin'),
    defaultFacilitatorUrl: null,
  },
  polygon: {
    chainId: 137,
    asset: usdCoin('0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', 'USD Coin'),
    defaultFacilitatorUrl: null,
  },
  arbitrum: {
    chainId: 42161,
    asset: usdCoin('0xaf88d065e77c8cC2239327C5EDb3A432268e5831', 'USD Coin'),
    defaultFacilitatorUrl: null,
  },
  'world-sepolia': {
    chainId: 4801,
    asset: usdCoin('0x66145f38cBAC35Ca6F1Dfb4914dF98F1614aeA88', 'USDC'),
    defaultFacilitatorUrl: null,
  },
  world: {
    chainId: 480,
    asset: usdCoin('0x79A02482A880bCE3F13e09Da970dC34db4CD24d1', 'USDC'),
    defaultFacilitatorUrl: null,
  },
  monad: {
    chainId: 143,
    asset: usdCoin('0x754704Bc059F8C67012fEd69BC8A327a5aafb603', 'USDC'),
    defaultFacilitatorUrl: null,
  },
}

/**
 * Networks named in the checklist that need Permit2 and a strict token list before they can be paid on. They are
 * refused by name, with a reason, rather than falling into the generic "unknown network" message.
 */
const NOT_YET_SUPPORTED: readonly { name: string; chainId: number }[] = [
  { name: 'pulsechain', chainId: 369 },
  { name: 'pulsechain-testnet', chainId: 943 },
  { name: 'bnb', chainId: 56 },
]

const DEFAULT_ROOT_URI = 'http://localhost:3456'
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const CAIP_EVM_ID = /^eip155:(\d+)$/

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

/**
 * The EVM chain id a CAIP-2 id names, or null when the text is not one.
 *
 * @param text - A setting value such as `eip155:8453`, or a plain name such as `base`.
 */
const caipChainId = (text: string): number | null => {
  const match = CAIP_EVM_ID.exec(text)
  return match ? Number(match[1]) : null
}

/**
 * Names the network a setting asks for, by short name or CAIP-2 id, or throws with the setting's name.
 *
 * @param text - The `BILLING_NETWORK` value, or undefined for the default.
 * @returns The canonical network name.
 */
const readNetwork = (text: string | undefined): BillingNetworkName => {
  const value = text?.trim() || 'base-sepolia'
  const chainId = caipChainId(value)
  const name = (Object.keys(PAYMENT_NETWORKS) as BillingNetworkName[]).find(
    (candidate) => candidate === value || PAYMENT_NETWORKS[candidate].chainId === chainId,
  )
  if (name) return name
  const unsupported = NOT_YET_SUPPORTED.find((entry) => entry.name === value || entry.chainId === chainId)
  if (unsupported) {
    throw new Error(`BILLING_NETWORK ${value} is not supported yet: it needs Permit2 and a strict token list`)
  }
  throw new Error(
    `BILLING_NETWORK must be one of ${Object.keys(PAYMENT_NETWORKS).join(', ')}, or the CAIP-2 id of one of them`,
  )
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
  const details = PAYMENT_NETWORKS[network]
  const payTo = env.BILLING_PAY_TO?.trim() || null
  if (payTo !== null && !EVM_ADDRESS.test(payTo)) throw new Error('BILLING_PAY_TO must be an EVM address')
  const facilitatorUrl = env.BILLING_FACILITATOR_URL?.trim() || details.defaultFacilitatorUrl
  if (payTo !== null && facilitatorUrl === null) throw new Error(`BILLING_FACILITATOR_URL is required on ${network}`)
  return {
    signInDomain: new URL(env.ROOT_URI || DEFAULT_ROOT_URI).host,
    network,
    paymentChainId: details.chainId,
    payTo,
    facilitatorUrl,
    facilitatorKey: env.BILLING_FACILITATOR_KEY?.trim() || null,
    dollarsPerCredit: readPositiveNumber(env.BILLING_DOLLARS_PER_CREDIT, 1),
    slotMonthlyDollars: readPositiveNumber(env.BILLING_SLOT_MONTHLY_DOLLARS, 10),
    slotItemCap: readPositiveInteger(env.BILLING_SLOT_ITEM_CAP, 10_000),
    slotByteCap: readPositiveInteger(env.BILLING_SLOT_BYTE_CAP, 1_073_741_824),
    graceDays: readPositiveInteger(env.BILLING_GRACE_DAYS, 7),
  }
}
