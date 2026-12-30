/**
 * @module item-image/follow-enumeration
 * Chooses how a followed contract's token numbers are listed for prewarming. ERC-721 with the Enumerable extension
 * lists by index (`tokenByIndex`). Without it, token numbers run from 0 or from 1 for `totalSupply()` tokens, the
 * start told by which of `tokenURI(0)` or `tokenURI(1)` answers. Every other standard (ERC-1155 included) is not
 * prewarmed; its items are stored on request.
 */
import type { ItemStandard } from './standards'

/** ERC-721 Enumerable, the interface id of `IERC721Enumerable` (EIP-721 extension). */
export const ERC721_ENUMERABLE_INTERFACE_ID = '0x780e9d63'

/** How to list a contract's tokens for prewarming. */
export type Enumeration =
  | { kind: 'enumerable'; total: bigint }
  | { kind: 'range'; first: bigint; total: bigint }
  | { kind: 'none'; reason: string }

/** The contract questions the choice asks. A revert or no answer is `undefined` or `false`. */
export interface EnumerationProbes {
  supportsInterface: (interfaceId: string) => Promise<boolean>
  totalSupply: () => Promise<bigint | undefined>
  /** Whether `tokenURI(tokenNumber)` answers. */
  hasTokenUri: (tokenNumber: bigint) => Promise<boolean>
}

/**
 * Chooses the enumeration of a contract.
 *
 * @param standard The contract's detected standard, or null when it follows none (then nothing is prewarmed).
 * @param probes The contract questions.
 * @returns How to list its tokens, or `none` with the reason prewarming is skipped.
 */
export async function chooseEnumeration(
  standard: ItemStandard | null,
  probes: EnumerationProbes,
): Promise<Enumeration> {
  if (standard === null) return { kind: 'none', reason: 'follows no item standard' }
  if (standard !== 'erc721') return { kind: 'none', reason: `standard ${standard} is not prewarmed` }
  const total = await probes.totalSupply()
  if (total === undefined) return { kind: 'none', reason: 'totalSupply() does not answer' }
  if (await probes.supportsInterface(ERC721_ENUMERABLE_INTERFACE_ID)) return { kind: 'enumerable', total }
  if (await probes.hasTokenUri(0n)) return { kind: 'range', first: 0n, total }
  if (await probes.hasTokenUri(1n)) return { kind: 'range', first: 1n, total }
  return { kind: 'none', reason: 'no enumeration and no token 0 or 1' }
}
