/**
 * @module utils/ledger
 * Pure helpers for the ledger: reading a chain from its CAIP-2 name.
 */
/** Matches a CAIP-2 name for an EVM chain, such as `eip155:8453`. */
const CAIP_CHAIN_PATTERN = /^eip155:(\d+)$/

/**
 * @param chain - The chain name the ledger stores, or null for a charge.
 * @returns The numeric chain id, or null when there is no chain or the name is not an EVM one.
 */
export const chainIdFromCaip = (chain: string | null): number | null => {
  const match = CAIP_CHAIN_PATTERN.exec(chain ?? '')
  return match === null ? null : Number(match[1])
}
