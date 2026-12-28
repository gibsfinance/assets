/**
 * @module item-image/standards
 * Works out which item standard a contract follows, from its ERC-165 answers. Only ERC-721 and
 * ERC-1155 are detected so far. ERC-404, ERC-3525 and ERC-6909 have no path yet, so they are not
 * detected here.
 */

/** Interface ids, from the EIP text (each is the XOR of its function selectors). */
export const INTERFACE_IDS = {
  /** EIP-165: `supportsInterface(bytes4)` itself. */
  erc165: '0x01ffc9a7',
  /** EIP-165: must answer false, so a contract that answers true to everything is not trusted. */
  invalid: '0xffffffff',
  /** EIP-721: the core non-fungible interface. */
  erc721: '0x80ac58cd',
  /** EIP-721: the metadata extension (`tokenURI`). */
  erc721Metadata: '0x5b5e139f',
  /** EIP-1155: the multi-token interface. */
  erc1155: '0xd9b67a26',
  /** EIP-1155: the metadata URI extension (`uri`). */
  erc1155MetadataUri: '0x0e89341c',
} as const

export type ItemStandard = 'erc721' | 'erc1155'

/** Answers whether a contract supports an interface id. A revert counts as no. */
export type SupportsInterface = (interfaceId: string) => Promise<boolean>

/**
 * Detect the item standard. A contract without ERC-165, or one that answers true to the invalid id,
 * is not detected at all: its answers cannot be trusted.
 *
 * @param supportsInterface Asks the contract one interface id.
 * @returns The standard, or null when none is detected.
 */
export async function detectItemStandard(supportsInterface: SupportsInterface): Promise<ItemStandard | null> {
  if (!(await supportsInterface(INTERFACE_IDS.erc165))) return null
  if (await supportsInterface(INTERFACE_IDS.invalid)) return null
  if (await supportsInterface(INTERFACE_IDS.erc721)) return 'erc721'
  if (await supportsInterface(INTERFACE_IDS.erc1155)) return 'erc1155'
  return null
}
