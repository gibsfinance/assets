/**
 * @module item-image/known-collections
 * Collections from before the item standards, which ERC-165, ERC-721 and ERC-1155 cannot find. Each entry says which
 * token numbers exist and how one token's picture is read, through the contract reads the item pipeline already
 * makes. Entries are keyed by `<chainId>:<lowercase address>`, and a collection not listed here is detected as before.
 */
import { PUNK_IMAGE_SVG_ABI } from './abi'
import type { ContractRead } from './chain-reader'
import type { ItemStandard } from './standards'

/** Reads one contract call. Resolves to the value, or undefined when the contract refuses. Throws when the chain cannot answer. */
export type KnownCollectionRead = (read: ContractRead) => Promise<unknown>

/** A collection that the item standards do not describe. */
export interface KnownCollection {
  /** The standard billing treats the collection as, so a pin of it is priced like one of that standard. */
  standard: ItemStandard
  /** Whether a token number names a token of the collection. */
  hasToken: (tokenNumber: bigint) => boolean
  /** The token's picture as a `data:` address, or undefined when the contract gives none. */
  readPictureUri: (tokenNumber: bigint, read: KnownCollectionRead) => Promise<string | undefined>
}

/** CryptoPunks on Ethereum, in lowercase so the key and the read need no checksum. */
const CRYPTOPUNKS_ADDRESS = '0xb47e3cd837ddf8e4c57f05d70ab865de6e193bbb'
/** The on-chain contract that holds every punk's picture. */
const CRYPTOPUNKS_DATA_ADDRESS = '0x16f5a35647d6f03d5d3da7b35409d65ba03af3b2'
/** Punks are numbered 0 to 9999. */
const CRYPTOPUNKS_LAST_TOKEN = 9999n
/**
 * Gas for one punk's picture read. The contract draws the picture on chain, and punk 1 needs about 14.5 million gas.
 * A 30 million limit covers the heaviest punk sampled (punk 3535, about 15.9 million) with room to spare.
 */
const CRYPTOPUNKS_READ_GAS_LIMIT = 30_000_000n

const cryptoPunks: KnownCollection = {
  standard: 'erc721',
  hasToken: (tokenNumber) => tokenNumber >= 0n && tokenNumber <= CRYPTOPUNKS_LAST_TOKEN,
  readPictureUri: async (tokenNumber, read) => {
    const value = await read({
      address: CRYPTOPUNKS_DATA_ADDRESS,
      abi: PUNK_IMAGE_SVG_ABI,
      functionName: 'punkImageSvg',
      args: [tokenNumber],
      gasLimit: CRYPTOPUNKS_READ_GAS_LIMIT,
    })
    return typeof value === 'string' ? value : undefined
  },
}

const KNOWN_COLLECTIONS: ReadonlyMap<string, KnownCollection> = new Map([[`1:${CRYPTOPUNKS_ADDRESS}`, cryptoPunks]])

/**
 * The known collection at an address on a chain, if there is one.
 *
 * @param chainId The chain id.
 * @param address The contract address, in any case.
 * @returns The collection, or undefined when it is not one of the known ones.
 */
export function knownCollectionOf(chainId: number, address: `0x${string}`): KnownCollection | undefined {
  return KNOWN_COLLECTIONS.get(`${chainId}:${address.toLowerCase()}`)
}
