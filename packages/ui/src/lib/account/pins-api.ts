/**
 * @module account/pins-api
 * Requests for the signed-in account's pinned contracts, daily usage, billing status and the add-contract
 * preview. A refused add is an answer, not an exception, so the form can say why.
 */
import { readJson, RequestFailure, send } from './account-api'

/** One pinned contract. Costs are whole micro-dollars per day. */
export type Pin = {
  chainId: number
  address: string
  /** The contract's name when the server knows it, otherwise null. */
  name: string | null
  standard: string | null
  pinnedAt: string
  itemsStored: number
  bytesStored: number
  lastInvalidatedAt: string | null
  dailyCostMicroDollars: number
}

/** One day of account usage. `balanceMicroDollars` is the balance at the end of that day. */
export type UsageDay = {
  day: string
  chargedMicroDollars: number
  contractsPinned: number
  itemsStored: number
  bytesStored: number
  balanceMicroDollars: number
}

/** The network billing settles on, and the price and caps of one pinned slot. */
export type BillingStatus = {
  enabled: boolean
  network: { chainId: number; name: string }
  dollarsPerCredit: number
  slotMonthlyDollars: number
  slotItemCap: number
  slotByteCap: number
}

/** What adding a contract would cost and whether it is a token contract, before the person confirms. */
export type PinPreview = { name: string | null; standard: string | null; dailyCostMicroDollars: number }

/** The outcome of adding a contract. Each refusal names its reason so the form can explain it. */
export type AddPinResult = { kind: 'added'; pin: Pin } | { kind: 'already-pinned' } | { kind: 'not-a-token-contract' }

/** The address-free route path of one pin, with the address in its own segment. */
const pinPath = (chainId: number, address: string): string => `/account/pins/${chainId}/${address}`

/** @returns The signed-in account's pinned contracts. */
export const fetchPins = async (): Promise<Pin[]> => {
  const body = await readJson<{ pins: Pin[] }>(await send('/account/pins'))
  return body.pins
}

/**
 * @param days - How many days back to read, ending today.
 * @returns One row per day, oldest first.
 */
export const fetchUsage = async (days: number): Promise<UsageDay[]> => {
  const body = await readJson<{ days: UsageDay[] }>(await send(`/account/usage?days=${days}`))
  return body.days
}

/** @returns Whether billing is on, the payment network, and the slot price and caps. */
export const fetchBillingStatus = async (): Promise<BillingStatus> =>
  readJson<BillingStatus>(await send('/billing/status'))

/**
 * @param chainId - The chain the contract lives on.
 * @param address - The contract address.
 * @returns The detected standard and the daily cost, before the contract is added.
 */
export const fetchPinPreview = async (chainId: number, address: string): Promise<PinPreview> => {
  const query = new URLSearchParams({ chainId: String(chainId), address })
  return readJson<PinPreview>(await send(`/account/pins/preview?${query.toString()}`))
}

/**
 * Pins a contract with the account's credits. Pinning never asks for payment.
 *
 * @param chainId - The chain the contract lives on.
 * @param address - The contract address.
 * @returns The new pin, or the refusal reason for a duplicate or a non-token contract.
 */
export const addPin = async (chainId: number, address: string): Promise<AddPinResult> => {
  const response = await send('/account/pins', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chainId, address }),
  })
  if (response.status === 409) return { kind: 'already-pinned' }
  if (response.status === 422) return { kind: 'not-a-token-contract' }
  if (response.status !== 201) throw new RequestFailure(response.status)
  return { kind: 'added', pin: (await response.json()) as Pin }
}

/**
 * Removes a pin. The server answers 204 with no body.
 *
 * @param chainId - The chain the contract lives on.
 * @param address - The contract address.
 */
export const removePin = async (chainId: number, address: string): Promise<void> => {
  const response = await send(pinPath(chainId, address), { method: 'DELETE' })
  if (response.status !== 204) throw new RequestFailure(response.status)
}
