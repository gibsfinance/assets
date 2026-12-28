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
