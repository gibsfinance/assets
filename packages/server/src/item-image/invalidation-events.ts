/**
 * @module item-image/invalidation-events
 * Decides which stored item pictures an event log makes stale. Three events say a picture changed:
 * ERC-4906 `MetadataUpdate(uint256 _tokenId)` and `BatchMetadataUpdate(uint256 _fromTokenId, uint256 _toTokenId)`
 * (https://eips.ethereum.org/EIPS/eip-4906), whose numbers are in the data because neither is indexed, and ERC-1155
 * `URI(string _value, uint256 indexed _id)` (https://eips.ethereum.org/EIPS/eip-1155), whose id is the second topic.
 * Everything here is pure; the pass that reads the logs is in `invalidation-pass.ts`.
 */
import { keccak256, stringToHex } from 'viem'

export const METADATA_UPDATE_TOPIC = keccak256(stringToHex('MetadataUpdate(uint256)'))
export const BATCH_METADATA_UPDATE_TOPIC = keccak256(stringToHex('BatchMetadataUpdate(uint256,uint256)'))
export const URI_TOPIC = keccak256(stringToHex('URI(string,uint256)'))

/** Every event topic the pass asks the node for. */
export const INVALIDATION_TOPICS: readonly `0x${string}`[] = [
  METADATA_UPDATE_TOPIC,
  BATCH_METADATA_UPDATE_TOPIC,
  URI_TOPIC,
]

/**
 * Most token numbers one batch event names before the whole contract is invalidated instead. Forgetting a contract
 * costs a refetch of its pictures, so the cut trades a few extra refetches for a bounded delete list.
 */
export const INVALIDATION_BATCH_LIMIT = 1000

/** A log as the node returns it: lowercase-or-mixed address, hex topics, hex data. */
export interface RawLog {
  address: string
  topics: readonly string[]
  data: string
}

/** The stored pictures of one contract to forget. `tokenNumbers` null means every stored item of the contract. */
export interface ContractInvalidation {
  contract: string
  tokenNumbers: bigint[] | null
}

/** A 32-byte word of hex data at `index`, or null when the data is too short to hold it. */
function dataWord(data: string, index: number): bigint | null {
  const start = 2 + index * 64
  const word = data.slice(start, start + 64)
  return word.length === 64 ? BigInt(`0x${word}`) : null
}

/** The token numbers from `from` to `to`, both included, or null when the range is empty or over the batch limit. */
function numberRange(from: bigint, to: bigint): bigint[] | null {
  if (to < from || to - from >= BigInt(INVALIDATION_BATCH_LIMIT)) return null
  const numbers: bigint[] = []
  for (let tokenNumber = from; tokenNumber <= to; tokenNumber += 1n) numbers.push(tokenNumber)
  return numbers
}

/**
 * What one log makes stale. A log whose data or topics are too short to read is treated as the whole contract
 * changing: forgetting too much costs a refetch, while missing a change keeps a wrong picture.
 *
 * @param log The log.
 * @returns The contract's stale pictures, or null when the event is not one this pass reads.
 */
export function invalidationFromLog(log: RawLog): ContractInvalidation | null {
  const contract = log.address.toLowerCase()
  const topic = log.topics[0]?.toLowerCase()
  const whole: ContractInvalidation = { contract, tokenNumbers: null }
  if (topic === URI_TOPIC) {
    const id = log.topics[1]
    return { contract, tokenNumbers: id === undefined ? null : [BigInt(id)] }
  }
  if (topic === METADATA_UPDATE_TOPIC) {
    const tokenNumber = dataWord(log.data, 0)
    return tokenNumber === null ? whole : { contract, tokenNumbers: numberRange(tokenNumber, tokenNumber) ?? null }
  }
  if (topic === BATCH_METADATA_UPDATE_TOPIC) {
    const from = dataWord(log.data, 0)
    const to = dataWord(log.data, 1)
    if (from === null || to === null) return whole
    return { contract, tokenNumbers: numberRange(from, to) }
  }
  return null
}

/**
 * The invalidations of the logs that come from a contract with stored items. A log from any other address is
 * dropped: its pictures are not stored, so there is nothing to forget.
 *
 * @param logs The logs read.
 * @param storedContracts Lowercase addresses of the contract with stored items on the chain.
 * @returns One invalidation per log that names stored pictures to forget.
 */
export function invalidationsFor(
  logs: readonly RawLog[],
  storedContracts: ReadonlySet<string>,
): ContractInvalidation[] {
  return logs
    .filter((log) => storedContracts.has(log.address.toLowerCase()))
    .map(invalidationFromLog)
    .filter((invalidation): invalidation is ContractInvalidation => invalidation !== null)
}

/** An inclusive range of block numbers. */
export interface BlockRange {
  fromBlock: number
  toBlock: number
}

/**
 * Split an inclusive block span into ranges of at most `size` blocks.
 *
 * @param fromBlock The first block.
 * @param toBlock The last block; an empty span gives no ranges.
 * @param size Most blocks per range.
 * @returns The ranges, in order.
 */
export function blockRanges(fromBlock: number, toBlock: number, size: number): BlockRange[] {
  const ranges: BlockRange[] = []
  for (let start = fromBlock; start <= toBlock; start += size) {
    ranges.push({ fromBlock: start, toBlock: Math.min(start + size - 1, toBlock) })
  }
  return ranges
}

/**
 * Split a list into pieces of at most `size` items.
 *
 * @param items The items.
 * @param size Most items per piece.
 * @returns The pieces, in order.
 */
export function chunks<T>(items: readonly T[], size: number): T[][] {
  const pieces: T[][] = []
  for (let start = 0; start < items.length; start += size) pieces.push(items.slice(start, start + size))
  return pieces
}
