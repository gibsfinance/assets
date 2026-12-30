/**
 * @module billing/pin-chain
 * The chain reads a pin needs: whether a chain id is configured, and which item standard a contract follows.
 * The reads use the item-image chain reader, so they share its time limit, gas cap and private-address guard.
 */
import type { Chain } from 'viem'
import { CONTRACT_NAME_ABI, DECIMALS_ABI, ERC165_ABI, ERC721_TOKEN_URI_ABI, OWNER_OF_ABI } from '../item-image/abi'
import { createChainReader, type ContractReader } from '../item-image/chain-reader'
import { detectItemStandard, type ItemStandard } from '../item-image/standards'

const PIN_CHAIN_TIMEOUT_MS = 5000
const PIN_READ_GAS_CAP = 8_000_000n

/** Raised when a chain cannot answer, so the caller can say the chain is down rather than that no standard was found. */
export class ChainUnavailable extends Error {}

/** Readers already built, one per chain id. */
const readers = new Map<number, ContractReader>()

/**
 * The configured chain with this id, or undefined. The chain list loads on first use.
 *
 * @param chainId The chain id.
 * @returns The chain, or undefined when it is not configured.
 */
export const findChain = async (chainId: number): Promise<Chain | undefined> =>
  Object.values((await import('../chains')).default()).find((candidate) => candidate.id === chainId)

/**
 * Detects the item standard of a contract through a reader. A read the chain could not answer throws
 * `ChainUnavailable`; a refusal counts as no answer.
 *
 * @param read The reader for the contract's chain.
 * @param address The contract address.
 * @returns The standard, or null when none is detected.
 */
export const detectContractStandard = (read: ContractReader, address: `0x${string}`): Promise<ItemStandard | null> => {
  const call = async (
    functionName: 'supportsInterface' | 'decimals' | 'ownerOf' | 'tokenURI',
    abi: typeof ERC165_ABI | typeof DECIMALS_ABI | typeof OWNER_OF_ABI | typeof ERC721_TOKEN_URI_ABI,
    args: readonly unknown[],
  ) => {
    const outcome = await read({ address, abi, functionName, args })
    if (outcome.ok) return outcome.value
    if (outcome.reason === 'unavailable') throw new ChainUnavailable('chain read failed')
    return undefined
  }
  return detectItemStandard({
    supportsInterface: async (interfaceId) => (await call('supportsInterface', ERC165_ABI, [interfaceId])) === true,
    hasDecimals: async () => (await call('decimals', DECIMALS_ABI, [])) !== undefined,
    // ERC-404 also answers as ERC-721 for token 1, which a plain ERC-20 with `decimals()` does not.
    hasTokenOneBehaviour: async () =>
      (await call('ownerOf', OWNER_OF_ABI, [1n])) !== undefined ||
      (await call('tokenURI', ERC721_TOKEN_URI_ABI, [1n])) !== undefined,
  })
}

/**
 * The reader for a configured chain, built on first use and kept for the next read.
 *
 * @param chainId The chain id.
 * @returns The reader.
 * @throws ChainUnavailable when the chain is not configured.
 */
export const readerForChain = async (chainId: number): Promise<ContractReader> => {
  const known = readers.get(chainId)
  if (known !== undefined) return known
  const chain = await findChain(chainId)
  if (chain === undefined) throw new ChainUnavailable('chain is not configured')
  const reader = createChainReader({ chain, timeoutMs: PIN_CHAIN_TIMEOUT_MS, gasCap: PIN_READ_GAS_CAP })
  readers.set(chainId, reader)
  return reader
}

/**
 * Detects the item standard of a contract on a configured chain.
 *
 * @param chainId The chain id; it must be configured (the caller checks with `findChain`).
 * @param address The contract address.
 * @returns The standard, or null when none is detected.
 */
export const detectPinStandard = async (chainId: number, address: `0x${string}`): Promise<ItemStandard | null> =>
  detectContractStandard(await readerForChain(chainId), address)

/**
 * Reads a contract's `name()` on a configured chain. A refusal, or a result that is not text, is null.
 *
 * @param chainId The chain id; it must be configured.
 * @param address The contract address.
 * @returns The name, or null when the contract gives none.
 * @throws ChainUnavailable when the chain cannot answer.
 */
export const readContractName = async (chainId: number, address: `0x${string}`): Promise<string | null> => {
  const outcome = await (
    await readerForChain(chainId)
  )({
    address,
    abi: CONTRACT_NAME_ABI,
    functionName: 'name',
    args: [],
  })
  if (outcome.ok) return cleanContractName(outcome.value)
  if (outcome.reason === 'unavailable') throw new ChainUnavailable('chain read failed')
  return null
}

/** The longest name kept. A contract can return any length, and the name is stored and shown. */
export const MAX_CONTRACT_NAME_LENGTH = 128

/**
 * Keeps a contract's name as text: trimmed, at most 128 characters, and null when it is not text or is empty.
 *
 * @param value What the contract returned.
 * @returns The name, or null.
 */
export const cleanContractName = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed.slice(0, MAX_CONTRACT_NAME_LENGTH)
}
