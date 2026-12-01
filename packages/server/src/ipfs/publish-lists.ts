/**
 * @module ipfs/publish-lists
 * Pins the current version of each token list to IPFS, and keeps the newest few pinned.
 *
 * For each list with a published version:
 *  1. build the canonical copy (`server/list/ipfs-snapshot.ts`), so the same rows give the same bytes;
 *  2. if that sha256 is already pinned for the list, do nothing;
 *  3. otherwise pin the exact bytes (`pinFileToIPFS`, CIDv1), write them to the image store, and record
 *     the CID.
 *
 * Retention then keeps the newest {@link RETAINED_LIST_SNAPSHOTS} pinned snapshots of each list and
 * unpins the rest. A CID that a kept snapshot still names is never unpinned, because identical bytes
 * can belong to two lists.
 *
 * Every dependency comes in through {@link PublishListsOptions}, so a run can be rehearsed with fakes.
 * A dry run calls nothing that changes state; its counts are the counts a real run would act on.
 */
import type { PinningClient } from '../image-store/ipfs'
import { hashBytes } from '../image-store/hash'
import type { BlobStore } from '../image-store/types'
import type { SnapshotList, SnapshotTokenRow } from '../server/list/ipfs-snapshot'
import { buildIpfsListSnapshot } from '../server/list/ipfs-snapshot'
import type { Pacer } from './pacer'
import { sanitizePinName } from './pin-name'

/** How many pinned snapshots each list keeps. The newest are kept. */
export const RETAINED_LIST_SNAPSHOTS = 3

/** A list that may have a published version, by its provider and list keys. */
export type PublishableList = { providerKey: string; listKey: string }

/** A snapshot row as the repository reports it. Times are milliseconds since the epoch. */
export type StoredSnapshot = {
  listId: string
  sha256: string
  cid: string
  publishedAtMs: number
  /** Null while the snapshot is pinned. */
  unpinnedAtMs: number | null
}

/** What the publisher needs from the database. The adapter is in `publish-repository.ts`. */
export interface PublishRepository {
  /** Every list with a published version, whatever its version number. */
  listPublishableLists(): Promise<PublishableList[]>
  /** The version `/list/:p/:l` serves, or null when none is served. Carries the creation time. */
  currentList(providerKey: string, listKey: string): Promise<SnapshotList | null>
  /** The tokens of one list version, in the order the list stores them. */
  listTokens(listId: string): Promise<SnapshotTokenRow[]>
  /** Every snapshot row of one list. */
  snapshotsOfList(listId: string): Promise<StoredSnapshot[]>
  /** Every snapshot row of every list. */
  allSnapshots(): Promise<StoredSnapshot[]>
  /** Records a pinned snapshot. Writing a row that exists again makes it pinned. */
  recordSnapshot(snapshot: {
    listId: string
    sha256: string
    cid: string
    byteSize: number
    publishedAtMs: number
  }): Promise<void>
  /** Records that a snapshot is no longer pinned. */
  markUnpinned(snapshot: { listId: string; sha256: string; unpinnedAtMs: number }): Promise<void>
}

/** Options for {@link publishListSnapshots}. */
export type PublishListsOptions = {
  /** When true, nothing is pinned, stored or recorded. Defaults are the command's, not this function's. */
  dryRun: boolean
  /** Lists handled at once. At least one. The pacer, not this number, sets the request rate. */
  concurrency: number
  /** Limits the run to one provider. */
  providerKey?: string
  /** Limits the run to one list. Needs `providerKey` to be meaningful. */
  listKey?: string
  /** The public address logos are built on. */
  logoBaseUrl: string
  repository: PublishRepository
  pinning: Pick<PinningClient, 'add' | 'unpin'>
  store: Pick<BlobStore, 'put'>
  pacer: Pacer
  /** Clock in milliseconds. */
  now: () => number
}

/** A problem with one list or one CID. The run goes on past it. */
export type PublishFailure = { target: string; message: string }

/**
 * What one run did. In a dry run, `newSnapshots` and `unpinnedSnapshots` count what a real run would do.
 */
export type PublishListsSummary = {
  dryRun: boolean
  /** Lists that matched the filter and have a served version. */
  listsConsidered: number
  /** Lists whose served version is already pinned, so nothing was sent. */
  alreadyPublished: number
  /** Snapshots pinned by this run, or, in a dry run, that would be pinned. */
  newSnapshots: number
  /** Snapshot rows that stopped being pinned, or, in a dry run, would stop. */
  unpinnedSnapshots: number
  failures: PublishFailure[]
}

type ListOutcome =
  | { kind: 'no-served-version' }
  | { kind: 'already-published' }
  | { kind: 'published' }
  | { kind: 'failed'; failure: PublishFailure }

/** The name a pin carries on the provider's dashboard. */
export const snapshotPinName = (target: string, sha256: string): string =>
  sanitizePinName(`gib list ${target} ${sha256.slice(0, 12)}`)

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * Runs up to `concurrency` calls of `work` at once, and returns the results in the order of `items`.
 *
 * @param items What to process.
 * @param concurrency How many run at once. At least one.
 * @param work Processes one item.
 * @returns One result per item, in order.
 */
export async function mapWithConcurrency<Item, Result>(
  items: readonly Item[],
  concurrency: number,
  work: (item: Item) => Promise<Result>,
): Promise<Result[]> {
  const results: Result[] = new Array<Result>(items.length)
  let nextIndex = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = nextIndex
      if (index >= items.length) return
      nextIndex += 1
      results[index] = await work(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker))
  return results
}

const matchesFilter =
  (options: Pick<PublishListsOptions, 'providerKey' | 'listKey'>) =>
  (list: PublishableList): boolean =>
    (options.providerKey === undefined || list.providerKey === options.providerKey) &&
    (options.listKey === undefined || list.listKey === options.listKey)

/** Builds, pins and records the served version of one list. Never throws: a failure is an outcome. */
const publishOneList = async (options: PublishListsOptions, list: PublishableList): Promise<ListOutcome> => {
  const target = `${list.providerKey}/${list.listKey}`
  try {
    const { repository, pinning, store, pacer, now, logoBaseUrl, dryRun } = options
    const current = await repository.currentList(list.providerKey, list.listKey)
    if (current === null) return { kind: 'no-served-version' }
    const tokens = await repository.listTokens(current.listId)
    const bytes = buildIpfsListSnapshot({ list: current, tokens, logoBaseUrl })
    const sha256 = hashBytes(bytes)
    const existing = (await repository.snapshotsOfList(current.listId)).find((row) => row.sha256 === sha256)
    if (existing !== undefined && existing.unpinnedAtMs === null) return { kind: 'already-published' }
    if (dryRun) return { kind: 'published' }
    await pacer.turn()
    const cid = await pinning.add(bytes, { name: snapshotPinName(target, sha256) })
    await store.put(bytes)
    await repository.recordSnapshot({
      listId: current.listId,
      sha256,
      cid,
      byteSize: bytes.byteLength,
      publishedAtMs: now(),
    })
    return { kind: 'published' }
  } catch (error) {
    return { kind: 'failed', failure: { target, message: errorMessage(error) } }
  }
}

/** The snapshot rows that should be unpinned: pinned, older than the newest kept, and not kept by another list. */
const snapshotsToUnpin = (rows: readonly StoredSnapshot[]): StoredSnapshot[] => {
  const pinned = rows.filter((row) => row.unpinnedAtMs === null)
  const keptKeys = new Set<string>()
  const keptCids = new Set<string>()
  const listIds = [...new Set(pinned.map((row) => row.listId))]
  for (const listId of listIds) {
    const newestFirst = pinned
      .filter((row) => row.listId === listId)
      .sort((first, second) => second.publishedAtMs - first.publishedAtMs)
    for (const row of newestFirst.slice(0, RETAINED_LIST_SNAPSHOTS)) {
      keptKeys.add(`${row.listId}\u0000${row.sha256}`)
      keptCids.add(row.cid)
    }
  }
  return pinned.filter((row) => !keptKeys.has(`${row.listId}\u0000${row.sha256}`) && !keptCids.has(row.cid))
}

/** Unpins the snapshots that retention releases. A CID whose unpin fails keeps its rows pinned. */
const applyRetention = async (
  options: PublishListsOptions,
): Promise<{ unpinnedSnapshots: number; failures: PublishFailure[] }> => {
  const { repository, pinning, pacer, now, dryRun } = options
  const releasable = snapshotsToUnpin(await repository.allSnapshots())
  if (dryRun) return { unpinnedSnapshots: releasable.length, failures: [] }
  const cids = [...new Set(releasable.map((row) => row.cid))]
  const outcomes = await mapWithConcurrency(cids, 1, async (cid) => {
    try {
      await pacer.turn()
      await pinning.unpin(cid)
      return { cid, failure: null }
    } catch (error) {
      return { cid, failure: { target: cid, message: errorMessage(error) } satisfies PublishFailure }
    }
  })
  const releasedCids = new Set(outcomes.filter((outcome) => outcome.failure === null).map((outcome) => outcome.cid))
  const rowsToMark = releasable.filter((row) => releasedCids.has(row.cid))
  for (const row of rowsToMark) {
    await repository.markUnpinned({ listId: row.listId, sha256: row.sha256, unpinnedAtMs: now() })
  }
  return {
    unpinnedSnapshots: rowsToMark.length,
    failures: outcomes.flatMap((outcome) => (outcome.failure === null ? [] : [outcome.failure])),
  }
}

/**
 * Pins the served version of each list that changed, then applies retention.
 *
 * @param options See {@link PublishListsOptions}.
 * @returns The summary. Its `failures` is empty when everything worked.
 */
export async function publishListSnapshots(options: PublishListsOptions): Promise<PublishListsSummary> {
  const lists = (await options.repository.listPublishableLists()).filter(matchesFilter(options))
  const outcomes = await mapWithConcurrency(lists, options.concurrency, (list) => publishOneList(options, list))
  const retention = await applyRetention(options)
  const served = outcomes.filter((outcome) => outcome.kind !== 'no-served-version')
  return {
    dryRun: options.dryRun,
    listsConsidered: served.length,
    alreadyPublished: outcomes.filter((outcome) => outcome.kind === 'already-published').length,
    newSnapshots: outcomes.filter((outcome) => outcome.kind === 'published').length,
    unpinnedSnapshots: retention.unpinnedSnapshots,
    failures: [
      ...outcomes.flatMap((outcome) => (outcome.kind === 'failed' ? [outcome.failure] : [])),
      ...retention.failures,
    ],
  }
}
