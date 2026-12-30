/**
 * @module item-image/solana-item
 * How a Solana NFT (a mint) maps onto the item picture store. A mint is one item, so it has no token number, and
 * the store keeps it under chain 501 with its 32 public-key bytes written as lowercase hex. That fits the existing
 * `item_image` columns (text contract, decimal token number), so no migration is needed, and lowercasing the hex
 * cannot merge two mints, which base58 text would allow when it differs only by case.
 */
import { decodeBase58, encodeBase58 } from '../collect/solana-metadata-parse'

/** The chain id Solana items are stored under. It is the SLIP-44 coin type of Solana, and no viem chain uses it. */
export const SOLANA_ITEM_CHAIN_ID = 501

/** Longest base58 text of a 32-byte address, so a long string is never decoded. */
const MAX_MINT_TEXT_LENGTH = 44
const PUBLIC_KEY_BYTES = 32

/**
 * The store address of a Solana mint: its 32 bytes as `0x` and lowercase hex.
 *
 * @param mint The mint, base58.
 * @returns The store address, or null when the text is not a 32-byte base58 address.
 */
export function solanaItemAddress(mint: string): `0x${string}` | null {
  if (mint.length > MAX_MINT_TEXT_LENGTH) return null
  const bytes = decodeBase58(mint)
  if (bytes?.length !== PUBLIC_KEY_BYTES) return null
  return `0x${Buffer.from(bytes).toString('hex')}`
}

/**
 * The base58 mint behind a store address written by `solanaItemAddress`.
 *
 * @param address The store address.
 * @returns The mint, base58.
 */
export function solanaMintOfAddress(address: `0x${string}`): string {
  return encodeBase58(Buffer.from(address.slice(2), 'hex'))
}
