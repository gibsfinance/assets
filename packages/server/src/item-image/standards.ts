/**
 * @module item-image/standards
 * Works out which item standard a contract follows. ERC-721, ERC-1155, ERC-3525 and ERC-6909 are
 * found through their ERC-165 answers. ERC-404 has no interface id, so it is found when the contract
 * does not answer ERC-165, answers `decimals()` (as an ERC-20 does too) and answers for token 1 the way an ERC-721
 * does (`ownerOf` or `tokenURI`), which an ERC-20 never does. DN404 and ERC-7631 are not detected.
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
  /** EIP-3525 (https://eips.ethereum.org/EIPS/eip-3525): the core `IERC3525` interface. */
  erc3525: '0xd5358140',
  /** EIP-6909 (https://eips.ethereum.org/EIPS/eip-6909): the core interface. Its metadata extension has no id. */
  erc6909: '0x0f632fb3',
} as const

/** The item standards the picture route serves. */
export type ItemStandard = 'erc721' | 'erc1155' | 'erc404' | 'erc3525' | 'erc6909'

/** Answers whether a contract supports an interface id. A revert counts as no. */
export type SupportsInterface = (interfaceId: string) => Promise<boolean>

/** The questions detection asks a contract. */
export interface StandardProbes {
  supportsInterface: SupportsInterface
  /** Whether the contract answers `decimals()`. A revert counts as no. */
  hasDecimals: () => Promise<boolean>
  /** Whether the contract answers `ownerOf(1)` or `tokenURI(1)`. A revert on both counts as no. */
  hasTokenOneBehaviour: () => Promise<boolean>
}

/**
 * Detect the item standard. A contract that answers ERC-165 with a true to the invalid id is not
 * detected at all: its answers cannot be trusted. A contract without ERC-165 is ERC-404 when it
 * answers `decimals()`. Whether it really serves items is decided by its token read.
 * `decimals()` alone does not prove ERC-404 (an ERC-20 answers it too), so the ERC-721 answers are asked as well.
 * shortcut: a contract whose token 1 is not minted yet is not detected, because both reads revert for it.
 *
 * @param probes The contract questions detection asks.
 * @returns The standard, or null when none is detected.
 */
export async function detectItemStandard({
  supportsInterface,
  hasDecimals,
  hasTokenOneBehaviour,
}: StandardProbes): Promise<ItemStandard | null> {
  if (!(await supportsInterface(INTERFACE_IDS.erc165))) {
    const isErc404 = (await hasDecimals()) && (await hasTokenOneBehaviour())
    return isErc404 ? 'erc404' : null
  }
  if (await supportsInterface(INTERFACE_IDS.invalid)) return null
  if (await supportsInterface(INTERFACE_IDS.erc721)) return 'erc721'
  if (await supportsInterface(INTERFACE_IDS.erc1155)) return 'erc1155'
  if (await supportsInterface(INTERFACE_IDS.erc3525)) return 'erc3525'
  if (await supportsInterface(INTERFACE_IDS.erc6909)) return 'erc6909'
  return null
}
