/**
 * @module utils/pins
 * Pure helpers for the pinned-contracts part of the account dashboard: chain names, block explorer links,
 * the chains a contract can be pinned on, address checks as the person types, and the warning threshold for
 * the balance.
 */

/** A chain a contract can be pinned on. */
export type PinChain = { chainId: number; name: string }

/** The display name of each chain the dashboard names, including chains a pin can name but the menu does not offer. */
const CHAIN_NAMES: Readonly<Record<number, string>> = {
  1: 'Ethereum',
  10: 'Optimism',
  369: 'PulseChain',
  8453: 'Base',
  42161: 'Arbitrum',
  84532: 'Base Sepolia',
}

/** The transaction page on each chain's block explorer. The hash is appended to it. */
const TRANSACTION_EXPLORERS: Readonly<Record<number, string>> = {
  1: 'https://etherscan.io/tx/',
  10: 'https://optimistic.etherscan.io/tx/',
  369: 'https://scan.pulsechain.com/tx/',
  8453: 'https://basescan.org/tx/',
  42161: 'https://arbiscan.io/tx/',
  84532: 'https://sepolia.basescan.org/tx/',
}

/** Below this many days of balance, the dashboard warns the person to top up. */
export const LOW_BALANCE_DAYS = 7

/** A contract address: `0x` and forty hexadecimal digits. */
const CONTRACT_ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/

/**
 * @param chainId - A chain identifier.
 * @returns The chain's name, or `Chain <id>` for a chain this list does not name.
 */
export const pinChainName = (chainId: number): string => CHAIN_NAMES[chainId] ?? `Chain ${chainId}`

/** How each item standard is written for a person. An unlisted value is shown as it came. */
const STANDARD_NAMES: Readonly<Record<string, string>> = {
  erc721: 'ERC-721',
  erc1155: 'ERC-1155',
  erc404: 'ERC-404',
  erc3525: 'ERC-3525',
  erc6909: 'ERC-6909',
}

/**
 * The name of an item standard as a person reads it: `erc721` shows as `ERC-721`.
 *
 * @param standard - The standard as the server reports it.
 * @returns The display name.
 */
export const standardName = (standard: string): string => STANDARD_NAMES[standard] ?? standard

/** The chains a contract can be pinned on. The payment network is one of them, so a pin needs no second chain. */
export const PIN_CHAINS: readonly PinChain[] = [1, 8453, 84532, 369].map((chainId) => ({
  chainId,
  name: pinChainName(chainId),
}))

/**
 * @param chainId - The chain the transaction settled on.
 * @param hash - The transaction hash.
 * @returns The block explorer page for the transaction, or null when the chain has no known explorer.
 */
export const transactionExplorerUrl = (chainId: number, hash: string): string | null => {
  const explorer = TRANSACTION_EXPLORERS[chainId]
  return explorer === undefined ? null : `${explorer}${hash}`
}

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
