/**
 * @module billing/top-up
 * Top-ups paid through x402. The route asks for payment; the facilitator verifies and settles it; only then
 * is one ledger row written. The credit goes to the signed-in account, never to the wallet that paid.
 */
import {
  x402HTTPResourceServer,
  x402ResourceServer,
  type FacilitatorClient,
  type RoutesConfig,
} from '@x402/core/server'
import { ExactEvmScheme } from '@x402/evm/exact/server'
import { PAYMENT_NETWORKS, type BillingSettings, type PaymentAsset } from './settings'

/** The path a top-up is posted to. The x402 route key is this path with the method in front. */
export const TOP_UP_PATH = '/billing/top-up'
/** The x402 route key for a top-up. */
export const TOP_UP_ROUTE = `POST ${TOP_UP_PATH}`
/** Most dollars one top-up may buy. A cap on a single payment, not a price. */
export const MAX_TOP_UP_DOLLARS = 1000

const WHOLE_CENTS = /^\d+(\.\d{1,2})?$/

/**
 * The dollars a top-up asks for. Only whole cents from one dollar to the cap are accepted.
 *
 * @param text - The `amount` query value, or undefined when it is missing.
 * @returns The dollars, or null when the text is not an acceptable amount.
 */
export const parseTopUpDollars = (text: string | undefined): number | null => {
  if (text === undefined || !WHOLE_CENTS.test(text)) return null
  const dollars = Number(text)
  return dollars >= 1 && dollars <= MAX_TOP_UP_DOLLARS ? dollars : null
}

/**
 * The CAIP-2 name x402 and the ledger use for an EVM chain, such as `eip155:84532`.
 *
 * @param chainId - The EVM chain id.
 */
export const caipNetworkOf = (chainId: number): `eip155:${number}` => `eip155:${chainId}`

/** An exact-scheme price: the USD Coin contract, the amount in its base units, and the EIP-712 domain. */
export type TopUpPrice = {
  asset: string
  amount: string
  extra: { name: string; version: string }
}

/** USD Coin has six decimals, so one cent is 10,000 base units. */
const BASE_UNITS_PER_CENT = 10_000n

/**
 * The price x402 charges for the top-up named in a request URL, in the payment network's USD Coin. The route
 * checks the amount before it asks for payment, so an unchecked amount here is a bug, and it throws rather than
 * charge a guess.
 *
 * @param url - The full request URL, with the `amount` query.
 * @param asset - The USD Coin contract and signing domain of the payment network.
 * @returns The price, with the amount in base units (5 dollars is "5000000").
 */
export const priceForTopUp = (url: string, asset: PaymentAsset): TopUpPrice => {
  const dollars = parseTopUpDollars(new URL(url).searchParams.get('amount') ?? undefined)
  if (dollars === null) throw new RangeError('amount must be whole cents from 1 to the cap')
  const cents = BigInt(Math.round(dollars * 100))
  return {
    asset: asset.address,
    amount: (cents * BASE_UNITS_PER_CENT).toString(),
    extra: { name: asset.domainName, version: asset.domainVersion },
  }
}

/**
 * Builds the x402 resource server that asks for top-up payments on the configured network.
 *
 * @param input.settings - The billing settings; the payment network comes from here.
 * @param input.payTo - The wallet that receives top-ups.
 * @param input.facilitator - Verifies and settles payments. A test passes a fake.
 * @returns The HTTP-level server the route calls for each request.
 */
export const createTopUpServer = (input: {
  settings: BillingSettings
  payTo: string
  facilitator: FacilitatorClient
}): x402HTTPResourceServer => {
  const network = caipNetworkOf(input.settings.paymentChainId)
  const resourceServer = new x402ResourceServer(input.facilitator).register(network, new ExactEvmScheme())
  const routes: RoutesConfig = {
    [TOP_UP_ROUTE]: {
      accepts: [
        {
          scheme: 'exact',
          price: ({ adapter }) => priceForTopUp(adapter.getUrl(), PAYMENT_NETWORKS[input.settings.network].asset),
          network,
          payTo: input.payTo,
        },
      ],
      description: 'Credit top-up for a gib.show account',
    },
  }
  return new x402HTTPResourceServer(resourceServer, routes)
}
