/**
 * @module utils/pins
 * Pure helpers for the pinned-contracts part of the account dashboard: the chains a contract can be pinned on,
 * address checks as the person types, and the warning threshold for the balance.
 */

/** A chain a contract can be pinned on. */
export type PinChain = { chainId: number; name: string }

/** The chains a contract can be pinned on. The payment network is one of them, so a pin needs no second chain. */
export const PIN_CHAINS: readonly PinChain[] = [
  { chainId: 1, name: 'Ethereum' },
  { chainId: 8453, name: 'Base' },
  { chainId: 84532, name: 'Base Sepolia' },
  { chainId: 369, name: 'PulseChain' },
]

/** Below this many days of balance, the dashboard warns the person to top up. */
export const LOW_BALANCE_DAYS = 7

/** A contract address: `0x` and forty hexadecimal digits. */
const CONTRACT_ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/

/**
 * @param chainId - A chain identifier.
 * @returns The chain's name, or `Chain <id>` for a chain this list does not name.
 */
export const pinChainName = (chainId: number): string =>
  PIN_CHAINS.find((chain) => chain.chainId === chainId)?.name ?? `Chain ${chainId}`

/**
 * Says what is wrong with a contract address as it is typed. Empty input is not yet a problem.
 *
 * @param input - The text in the address field.
 * @returns The sentence to show, or null when the address is valid or nothing is typed yet.
 */
export const contractAddressProblem = (input: string): string | null => {
  const trimmed = input.trim()
  if (trimmed === '') return null
  if (CONTRACT_ADDRESS_PATTERN.test(trimmed)) return null
  if (trimmed.length !== 42 || !trimmed.startsWith('0x')) return 'A contract address is 42 characters: 0x and 40 more.'
  return 'A contract address uses only the digits 0 to 9 and the letters a to f after 0x.'
}

/**
 * @param days - Days of balance left, or null when nothing is spent.
 * @returns True when the balance covers fewer than `LOW_BALANCE_DAYS` days.
 */
export const isLowBalance = (days: number | null): boolean => days !== null && days < LOW_BALANCE_DAYS

/**
 * @param count - Whole days.
 * @returns `1 day` or `N days`.
 */
export const formatDayCount = (count: number): string => (count === 1 ? '1 day' : `${count} days`)

/** A contract the person has typed in, ready to preview and pin. */
export type PinDraft = { chainId: number; address: string }

/**
 * @param chainId - The chain picked in the menu.
 * @param input - The address as typed.
 * @returns The draft when the address is complete and valid, otherwise null.
 */
export const pinDraftFrom = (chainId: number, input: string): PinDraft | null => {
  const address = input.trim()
  return CONTRACT_ADDRESS_PATTERN.test(address) ? { chainId, address } : null
}

/**
 * @param pin - A pinned contract, or anything with its chain and address.
 * @returns A key that is unique per chain and address, for React lists and the removal in progress.
 */
export const pinKey = (pin: { chainId: number; address: string }): string => `${pin.chainId}:${pin.address}`
