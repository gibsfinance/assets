/**
 * @module item-image/abi
 * The function signatures the item image reads. Each is the standard's own, so the selectors match the
 * contracts the EIPs describe.
 */

/** EIP-165 `supportsInterface(bytes4) returns (bool)`. */
export const ERC165_ABI = [
  {
    type: 'function',
    name: 'supportsInterface',
    stateMutability: 'view',
    inputs: [{ name: 'interfaceId', type: 'bytes4' }],
    outputs: [{ name: '', type: 'bool' }],
  },
] as const

/** EIP-721 metadata `tokenURI(uint256) returns (string)`. */
/** EIP-721 `ownerOf(uint256) returns (address)`. An ERC-20 has no such function, so it reverts. */
export const OWNER_OF_ABI = [
  {
    type: 'function',
    name: 'ownerOf',
    stateMutability: 'view',
    inputs: [{ name: 'tokenId', type: 'uint256' }],
    outputs: [{ name: '', type: 'address' }],
  },
] as const

export const ERC721_TOKEN_URI_ABI = [
  {
    type: 'function',
    name: 'tokenURI',
    stateMutability: 'view',
    inputs: [{ name: 'tokenId', type: 'uint256' }],
    outputs: [{ name: '', type: 'string' }],
  },
] as const

/** EIP-1155 metadata `uri(uint256) returns (string)`. */
export const ERC1155_URI_ABI = [
  {
    type: 'function',
    name: 'uri',
    stateMutability: 'view',
    inputs: [{ name: 'id', type: 'uint256' }],
    outputs: [{ name: '', type: 'string' }],
  },
] as const

/** EIP-20 / ERC-404 `decimals() returns (uint8)`, asked only to tell a fungible-first contract apart. */
export const DECIMALS_ABI = [
  {
    type: 'function',
    name: 'decimals',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint8' }],
  },
] as const

/** EIP-7572 `contractURI() returns (string)`: the collection's JSON document. */
export const CONTRACT_URI_ABI = [
  {
    type: 'function',
    name: 'contractURI',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'string' }],
  },
] as const

/** ERC-721 metadata `name() returns (string)`, the collection's name. A contract without it reverts. */
export const CONTRACT_NAME_ABI = [
  {
    type: 'function',
    name: 'name',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'string' }],
  },
] as const

/**
 * The CryptoPunks data contract's `punkImageSvg(uint16) returns (string)`: one punk's picture, as a `data:` address
 * of SVG markup. The punks predate ERC-721, so this contract is the only place their pictures live.
 */
export const PUNK_IMAGE_SVG_ABI = [
  {
    type: 'function',
    name: 'punkImageSvg',
    stateMutability: 'view',
    inputs: [{ name: 'index', type: 'uint16' }],
    outputs: [{ name: '', type: 'string' }],
  },
] as const
