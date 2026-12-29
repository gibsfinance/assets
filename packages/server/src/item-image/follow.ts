/**
 * @module item-image/follow
 * Keeps the contracts named by `ITEM_FOLLOWED_CONTRACTS` pinned and current. Each collection pass first reconciles
 * the configuration pins (a new contract is pinned, a removed one loses its configuration pin and nothing else), then
 * prewarms: up to a budget of item pictures not yet stored, resuming where the last pass stopped. A pin made by hand
 * or by an account is never removed here. The database and chain reads are passed in, so the rules are tested with fakes.
 */
import type { ContractRead, ContractReader } from './chain-reader'
import { ERC165_ABI, ERC721_TOKEN_URI_ABI } from './abi'
import type { FollowedContract } from './follow-config'
import { chooseEnumeration, type EnumerationProbes } from './follow-enumeration'
import type { ItemImageAnswer, ItemImageRequest } from './item-image'
import type { StoredPicture, StoredItemRequest } from './item-store'
import type { ItemStandard } from './standards'

/** A contract's pin as the rules see it. `standard` is null for a pin made before detection was stored. */
export interface FollowedPin {
  fromConfiguration: boolean
  standard: ItemStandard | null
}

/** What the rules keep between passes. Tests pass fakes; the database adapter is in `follow-storage.ts`. */
export interface FollowStorage {
  pinFor: (target: FollowedContract) => Promise<FollowedPin | undefined>
  insertConfiguredPin: (target: FollowedContract & { standard: ItemStandard }) => Promise<void>
  configuredContracts: () => Promise<FollowedContract[]>
  isItemStored: (target: FollowedContract, tokenNumber: bigint) => Promise<boolean>
  readCursor: (target: FollowedContract) => Promise<bigint>
  writeCursor: (target: FollowedContract, cursor: bigint) => Promise<void>
  /** Forgets a contract's cursor when its configuration pin is removed. */
  forgetCursor: (target: FollowedContract) => Promise<void>
}

/** The reads and writes a pass uses beyond storage. */
export interface FollowDependencies {
  storage: FollowStorage
  readerFor: (chainId: number) => Promise<ContractReader>
  /** Detects a contract's standard. Throws when the chain cannot answer. */
  detect: (target: FollowedContract) => Promise<ItemStandard | null>
  /** Removes a configuration pin and demotes its stored items. Returns the items demoted. */
  unpin: (target: FollowedContract) => Promise<number>
  /** Answers one item the way the item route does. */
  answer: (chainId: number, request: ItemImageRequest) => Promise<ItemImageAnswer>
  /** Stores a picture for a pinned item. Never throws. */
  offer: (request: StoredItemRequest, picture: StoredPicture) => Promise<void>
  log: (message: string, ...values: unknown[]) => void
}

/** Chain reads one pass may make for one contract's token scan. Bounds a contract whose tokens are mostly stored. */
export const PREWARM_SCAN_FACTOR = 10n

/** A contract's prewarm stops after this many `unavailable` answers in a row, so a dead chain does not hold the pass. */
export const PREWARM_UNAVAILABLE_LIMIT = 5

/** How far one prewarm pass may go: the most pictures fetched, and the moment (epoch milliseconds) it must stop by. */
export interface PrewarmLimits {
  budget: number
  deadline: number
  now: () => number
}

/** Pictures fetched so far in one pass. Shared across contracts, and counted before each fetch. */
interface PrewarmSpend {
  fetched: number
}

/** ERC-721 Enumerable: the total number of tokens. */
const TOTAL_SUPPLY_ABI = [
  { type: 'function', name: 'totalSupply', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
] as const

/** ERC-721 Enumerable: the token number at an index. */
const TOKEN_BY_INDEX_ABI = [
  {
    type: 'function',
    name: 'tokenByIndex',
    stateMutability: 'view',
    inputs: [{ name: 'index', type: 'uint256' }],
    outputs: [{ type: 'uint256' }],
  },
] as const

const keyOf = (target: FollowedContract): string => `${target.chainId}:${target.contract}`

/**
 * One chain read. A refusal is `undefined`; a chain that cannot answer throws, so the pass keeps its progress.
 *
 * @param read The contract reader.
 * @param request The call.
 * @returns The value, or undefined on a refusal.
 */
async function readValue(read: ContractReader, request: ContractRead): Promise<unknown> {
  const outcome = await read(request)
  if (outcome.ok) return outcome.value
  if (outcome.reason === 'unavailable') throw new Error('chain read failed')
  return undefined
}

/**
 * The enumeration questions for one contract.
 *
 * @param read The contract reader.
 * @param address The contract address.
 * @returns The probes `chooseEnumeration` asks.
 */
function probesFor(read: ContractReader, address: `0x${string}`): EnumerationProbes {
  return {
    supportsInterface: async (interfaceId) =>
      (await readValue(read, { address, abi: ERC165_ABI, functionName: 'supportsInterface', args: [interfaceId] })) ===
      true,
    totalSupply: async () => {
      const value = await readValue(read, { address, abi: TOTAL_SUPPLY_ABI, functionName: 'totalSupply', args: [] })
      return typeof value === 'bigint' ? value : undefined
    },
    hasTokenUri: async (tokenNumber) =>
      (await readValue(read, {
        address,
        abi: ERC721_TOKEN_URI_ABI,
        functionName: 'tokenURI',
        args: [tokenNumber],
      })) !== undefined,
  }
}

/**
 * Makes the configuration pins match the configured contracts. A contract is detected only when it has no pin yet.
 * A contract that follows no standard, or whose chain cannot answer, is logged and retried next pass. A pin that is not
 * a configuration pin is never removed.
 *
 * @param desired The configured contracts.
 * @param dependencies The storage and the chain reads.
 * @returns How many pins were added and removed.
 */
export async function reconcileFollowedContracts(
  desired: readonly FollowedContract[],
  dependencies: FollowDependencies,
): Promise<{ added: number; removed: number }> {
  const { storage, detect, unpin, log } = dependencies
  let added = 0
  for (const target of desired) {
    if ((await storage.pinFor(target)) !== undefined) continue
    const standard = await detect(target).catch(() => {
      log('item follow: %d:%s could not be read, retried next pass', target.chainId, target.contract)
      return undefined
    })
    if (standard === undefined) continue
    if (standard === null) {
      log('item follow: %d:%s follows no item standard, skipped', target.chainId, target.contract)
      continue
    }
    await storage.insertConfiguredPin({ ...target, standard })
    added += 1
  }
  const wanted = new Set(desired.map(keyOf))
  let removed = 0
  for (const configured of await storage.configuredContracts()) {
    if (wanted.has(keyOf(configured))) continue
    await unpin(configured)
    removed += 1
  }
  return { added, removed }
}

/**
 * Stores up to `limits.budget` item pictures not yet stored, across the pinned configured contracts, in the order given.
 * The pass stops at `limits.deadline`, checked before each item. One contract that fails is logged and the rest run.
 *
 * @param desired The configured contracts.
 * @param limits The most pictures and the moment the pass must stop by.
 * @param dependencies The storage, the chain reads and the answer.
 * @returns How many pictures were fetched (stored or not).
 */
export async function prewarmFollowedContracts(
  desired: readonly FollowedContract[],
  limits: PrewarmLimits,
  dependencies: FollowDependencies,
): Promise<number> {
  const spend: PrewarmSpend = { fetched: 0 }
  for (const target of desired) {
    if (spend.fetched >= limits.budget || limits.now() >= limits.deadline) break
    await prewarmContract(target, limits, spend, dependencies).catch(() => {
      dependencies.log('item follow: %d:%s prewarm failed, progress kept', target.chainId, target.contract)
    })
  }
  return spend.fetched
}

/**
 * Prewarms one contract. It needs a pin; the standard comes from the pin, or is detected when the pin has none.
 * The spend is counted before each fetch, so a fetch that throws still uses its place in the budget.
 *
 * @param target The contract.
 * @param limits The pass limits.
 * @param spend The pass's running count, shared by every contract.
 * @param dependencies The rules' dependencies.
 * @returns Nothing; the spend and the cursor are the result.
 */
async function prewarmContract(
  target: FollowedContract,
  limits: PrewarmLimits,
  spend: PrewarmSpend,
  dependencies: FollowDependencies,
): Promise<void> {
  const { storage, log } = dependencies
  const pin = await storage.pinFor(target)
  if (pin === undefined) return
  const standard = pin.standard !== null ? pin.standard : await dependencies.detect(target)
  if (standard === null) {
    skipWithoutStandard(target, log)
    return
  }
  const read = await dependencies.readerFor(target.chainId)
  const address = target.contract as `0x${string}`
  const enumeration = await chooseEnumeration(standard, probesFor(read, address))
  if (enumeration.kind === 'none') {
    log('item follow: %d:%s not prewarmed, %s', target.chainId, target.contract, enumeration.reason)
    return
  }
  if (enumeration.total === 0n) return
  const { total } = enumeration
  const start = await storage.readCursor(target)
  let steps = 0n
  let unavailableRun = 0
  try {
    while (
      spend.fetched < limits.budget &&
      steps < total &&
      steps < BigInt(limits.budget) * PREWARM_SCAN_FACTOR &&
      limits.now() < limits.deadline &&
      unavailableRun < PREWARM_UNAVAILABLE_LIMIT
    ) {
      const index = (start + steps) % total
      const tokenNumber = await tokenAt(enumeration, index, read, address)
      if (tokenNumber === undefined) break
      steps += 1n
      if (await storage.isItemStored(target, tokenNumber)) continue
      const request = { chainId: target.chainId, address, tokenNumber }
      spend.fetched += 1
      const answer = await dependencies.answer(target.chainId, request)
      unavailableRun = answer.kind === 'unavailable' ? unavailableRun + 1 : 0
      if (answer.kind === 'image') await dependencies.offer(request, answer)
    }
  } finally {
    await storage.writeCursor(target, (start + steps) % total)
  }
}

/**
 * The token number at an index of a contract's list.
 *
 * @param enumeration The chosen enumeration (not `none`).
 * @param index The index into the list.
 * @param read The contract reader.
 * @param address The contract address.
 * @returns The token number, or undefined when the contract refuses the index.
 */
async function tokenAt(
  enumeration: { kind: 'enumerable' } | { kind: 'range'; first: bigint },
  index: bigint,
  read: ContractReader,
  address: `0x${string}`,
): Promise<bigint | undefined> {
  if (enumeration.kind === 'range') return enumeration.first + index
  const value = await readValue(read, { address, abi: TOKEN_BY_INDEX_ABI, functionName: 'tokenByIndex', args: [index] })
  return typeof value === 'bigint' ? value : undefined
}

/**
 * Logs that a contract follows no item standard, so it is not prewarmed.
 *
 * @param target The contract.
 * @param log The logger.
 */
function skipWithoutStandard(target: FollowedContract, log: FollowDependencies['log']): void {
  log('item follow: %d:%s follows no item standard, not prewarmed', target.chainId, target.contract)
}
