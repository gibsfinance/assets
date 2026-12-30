/**
 * @module item-image/item-store
 * Keeps the sanitized pictures of hot and pinned items in the image store, and answers from there before the
 * chain or the metadata is asked again.
 *
 * - Hot: an item asked for more than `hotRequestThreshold` times within `hotWindowMs` is stored. Hot storage keeps
 *   at most `hotMaxItems` pictures and `hotMaxBytes` bytes, and evicts the least recently requested first while
 *   either bound is passed. A picture over `hotMaxBytes` on its own is not stored as hot.
 * - Pinned: every item of a pinned contract is stored on its first request, and never evicted. Pinned storage has
 *   its own bound, `pinnedMaxItems`; past it a new pinned picture is not stored, and the request is proxied.
 *
 * Stored files are left in the image store when a row goes; `images gc` removes them once no row names them.
 */
import { and, asc, eq, inArray, ne, or, sql } from 'drizzle-orm'
import config from '../../config'
import { getDrizzle, type DrizzleDB, type DrizzleTx } from '../db/drizzle'
import * as s from '../db/schema'
import { getImageStore, type BlobStore } from '../image-store'
import { log } from '../logger'
import type { ItemImageRequest } from './item-image'

/** An item request with its token number. Collection pictures have none and are never stored. */
export type StoredItemRequest = ItemImageRequest & { tokenNumber: bigint }
import { fitsWithinSlot } from '../billing/pins'
import { createRequestCounter } from './request-counter'
import { createConcurrencyGate, GATE_FULL, type ConcurrencyGate } from '../server/image/concurrency-gate'

/**
 * How long a stored item's last request time is kept as written. A request inside this window does not write
 * again, so a busy item costs one write per window. Eviction order is therefore exact to this window, not to the
 * request: an item served often is never older than the window in the store.
 */
export const ITEM_TOUCH_INTERVAL_MS = 5 * 60 * 1000

/** Hot rows read per eviction step. Eviction reads the oldest rows in steps of this size until the bounds hold. */
const EVICTION_BATCH_ROWS = 100

/**
 * Holds every pinned write in turn, so the global pinned bound holds across contracts. Distinct from the migration
 * and publishing locks.
 */
const PINNED_WRITE_LOCK_KEY = 4_716_150_021

/** Pinned writes this process runs at once. A write past the line below is dropped, since storing is best effort. */
const PINNED_WRITE_CONCURRENCY = 4
const PINNED_WRITE_QUEUE = 16

/** How long a pinned write waits for the pin lock and the pin row. Past it the picture is served without being stored. */
const PINNED_WRITE_LOCK_WAIT_MS = 2000

/** Postgres's `lock_not_available`: a statement gave up waiting for a lock. */
const LOCK_NOT_AVAILABLE = '55P03'

/** The `code` on an error, or undefined when it has none. */
const errorCode = (error: unknown): unknown => (error instanceof Object && 'code' in error ? error.code : undefined)

/** Whether a query gave up waiting for a lock, directly or as the cause of an error the query layer wrapped. */
const isLockTimeout = (error: unknown): boolean => {
  const cause = error instanceof Object && 'cause' in error ? error.cause : undefined
  return errorCode(error) === LOCK_NOT_AVAILABLE || errorCode(cause) === LOCK_NOT_AVAILABLE
}

/** Where a query runs: the database, or a transaction on it. */
type Executor = DrizzleDB | DrizzleTx

/** The digest and length the blob store reports for a stored picture. */
type BlobStat = Awaited<ReturnType<BlobStore['put']>>

/** What a pinned write found: stored, refused by a bound, or no longer pinned as the offer saw it. */
type PinnedWriteOutcome = 'stored' | 'full' | 'unpinned'

/** A hot row as eviction sees it: its key and its size, oldest first. */
export interface HotRow {
  chainId: number
  contract: string
  tokenNumber: string
  byteSize: number
}

/** The hot storage totals the bounds are checked against. */
export interface HotTotals {
  count: number
  bytes: number
}

/** A picture read back from the store, ready to send. */
export interface StoredPicture {
  mediaType: string
  bytes: Buffer
}

/** The limits the store applies. Read once from configuration by {@link itemStore}. */
export interface ItemStoreSettings {
  /** An item is stored when it was asked for more than this many times within the window. */
  hotRequestThreshold: number
  hotWindowMs: number
  hotMaxItems: number
  /** Most bytes the hot pictures may hold together. Pinned pictures do not count. */
  hotMaxBytes: number
  pinnedMaxItems: number
  /** Most items an owned pin's contract may store (billing `slotItemCap`). Admin pins have no slot. */
  slotItemCap: number
  /** Most bytes an owned pin's contract may store (billing `slotByteCap`). */
  slotByteCap: number
  /** A stored item's last request time is written only when the stored value is older than this. */
  touchIntervalMs: number
}

/** What {@link createItemStore} needs. Tests pass fakes. */
export interface ItemStoreDependencies {
  database: DrizzleDB
  store: BlobStore
  now: () => number
  settings: ItemStoreSettings
  /** Runs the pinned writes. Defaults to a gate of `PINNED_WRITE_CONCURRENCY` with a line of `PINNED_WRITE_QUEUE`. */
  pinnedWriteGate?: ConcurrencyGate
}

/** A contract whose items are stored and never evicted. */
export interface PinnedContract {
  chainId: number
  contract: string
  pinnedAt: Date
  ownerId: string | null
  note: string | null
  /** True when `ITEM_FOLLOWED_CONTRACTS` made the pin. */
  fromConfiguration: boolean
}

/** The contract and, optionally, the token numbers an invalidation or a pin names. */
export interface ItemTarget {
  chainId: number
  contract: string
}

/** The item store. The handler uses the first two functions; the admin command and invalidation use the rest. */
export interface ItemStore {
  /** The stored picture of an item, or null when it is not stored (or its file is gone). Never throws. */
  serveStored: (request: StoredItemRequest) => Promise<StoredPicture | null>
  /** Offers a picture the service just produced, as sanitized bytes. Stores it when the item qualifies. Never throws. */
  offer: (request: StoredItemRequest, picture: StoredPicture) => Promise<void>
  /** Deletes stored item rows for a contract: the named token numbers, or every item when none are named. Returns the rows removed. */
  forgetStoredItems: (target: ItemTarget & { tokenNumbers?: readonly bigint[] }) => Promise<number>
  pinContract: (target: ItemTarget & { note: string | null }) => Promise<void>
  /** Unpins a contract. Its items become hot, so the hot bound applies to them from now on. Returns the items demoted. */
  unpinContract: (target: ItemTarget) => Promise<number>
  /**
   * Releases a pin only when `ownerId` owns it. One statement deletes the pin, and its stored items become hot in the
   * same transaction, only when a row was deleted. Returns true when this owner's pin was released.
   */
  releaseOwnedPin: (target: ItemTarget & { ownerId: string }) => Promise<boolean>
  listPinnedContracts: () => Promise<PinnedContract[]>
}

/**
 * The contract address in the form the store keeps: lowercase.
 *
 * @param address The address as the request gave it.
 * @returns The lowercase address.
 */
export function normalizeContract(address: string): string {
  return address.toLowerCase()
}

/**
 * The hot rows to evict, oldest first, until the count and the bytes are both within their bounds.
 *
 * @param rows Hot rows, least recently requested first.
 * @param totals The hot count and bytes now.
 * @param bounds The hot item and byte bounds.
 * @returns The rows to delete, in the order given; empty when the store is within both bounds.
 */
export function chooseHotEvictions(
  rows: readonly HotRow[],
  totals: HotTotals,
  bounds: { maxItems: number; maxBytes: number },
): HotRow[] {
  const victims: HotRow[] = []
  let count = totals.count
  let bytes = totals.bytes
  for (const row of rows) {
    if (count <= bounds.maxItems && bytes <= bounds.maxBytes) break
    victims.push(row)
    count -= 1
    bytes -= row.byteSize
  }
  return victims
}

/**
 * Whether a stored item's last request time is old enough to write again.
 *
 * @param lastRequestedAtMs The stored time, in milliseconds.
 * @param nowMs The current time, in milliseconds.
 * @param intervalMs The window from {@link ITEM_TOUCH_INTERVAL_MS}.
 * @returns True when the stored time is at least one window old.
 */
export function needsTouch(lastRequestedAtMs: number, nowMs: number, intervalMs: number): boolean {
  return nowMs - lastRequestedAtMs >= intervalMs
}

/**
 * Build the item store over the given database, image store, clock and limits.
 *
 * @param dependencies See {@link ItemStoreDependencies}.
 * @returns The store.
 */
export function createItemStore({
  database,
  store,
  now,
  settings,
  pinnedWriteGate = createConcurrencyGate({ limit: PINNED_WRITE_CONCURRENCY, maxQueue: PINNED_WRITE_QUEUE }),
}: ItemStoreDependencies): ItemStore {
  const reportedLockTimeouts = new Set<string>()
  /** Logs a lock timeout once per distinct message, so a busy pin does not fill the log. */
  const reportLockTimeout = (message: string): void => {
    if (reportedLockTimeouts.has(message)) return
    reportedLockTimeouts.add(message)
    log(
      'item store: a pinned write timed out waiting for a lock, the picture was served without storing it: %s',
      message,
    )
  }
  const counter = createRequestCounter({
    now,
    windowMs: settings.hotWindowMs,
    keepPerItem: settings.hotRequestThreshold + 1,
  })
  const itemRow = (chainId: number, contract: string, tokenNumber: bigint) =>
    and(
      eq(s.itemImage.chainId, chainId),
      eq(s.itemImage.contract, contract),
      eq(s.itemImage.tokenNumber, tokenNumber.toString()),
    )
  const contractRows = (chainId: number, contract: string) =>
    and(eq(s.itemImage.chainId, chainId), eq(s.itemImage.contract, contract))
  const countWithReason = async (executor: Executor, reason: 'pinned'): Promise<number> => {
    const [row] = await executor
      .select({ count: sql<number>`count(*)::int` })
      .from(s.itemImage)
      .where(eq(s.itemImage.reason, reason))
    return row.count
  }
  const hotTotals = async (): Promise<HotTotals> => {
    const [row] = await database
      .select({
        count: sql<number>`count(*)::int`,
        bytes: sql<string>`coalesce(sum(${s.itemImage.byteSize}), 0)::text`,
      })
      .from(s.itemImage)
      .where(eq(s.itemImage.reason, 'hot'))
    return { count: row.count, bytes: Number(row.bytes) }
  }

  /** The owner of a pinned contract (null for an admin pin), or undefined when the contract is not pinned. */
  const pinOwnerOf = async (chainId: number, contract: string): Promise<{ ownerId: string | null } | undefined> => {
    const [row] = await database
      .select({ ownerId: s.itemPinnedContract.ownerId })
      .from(s.itemPinnedContract)
      .where(and(eq(s.itemPinnedContract.chainId, chainId), eq(s.itemPinnedContract.contract, contract)))
      .limit(1)
    return row
  }

  /** Whether one more picture fits an owned pin's slot. The item's own row is not counted, since it is replaced. */
  const fitsOwnedSlot = async (
    executor: Executor,
    request: StoredItemRequest,
    contract: string,
    picture: StoredPicture,
  ): Promise<boolean> => {
    const [row] = await executor
      .select({
        count: sql<number>`count(*)::int`,
        bytes: sql<string>`coalesce(sum(${s.itemImage.byteSize}), 0)::text`,
      })
      .from(s.itemImage)
      .where(and(contractRows(request.chainId, contract), ne(s.itemImage.tokenNumber, request.tokenNumber.toString())))
    return fitsWithinSlot({ itemsStored: row.count, bytesStored: Number(row.bytes) }, picture.bytes.byteLength, {
      itemCap: settings.slotItemCap,
      byteCap: settings.slotByteCap,
    })
  }

  /**
   * Whether one more picture fits the pinned bound and, for an owned pin, its slot. It runs unlocked as a pre-check,
   * and under the pin lock as the decision.
   */
  const pinnedRoomFor = async (
    executor: Executor,
    request: StoredItemRequest,
    contract: string,
    picture: StoredPicture,
    ownerId: string | null,
  ): Promise<boolean> => {
    if ((await countWithReason(executor, 'pinned')) >= settings.pinnedMaxItems) return false
    // An owned pin stays within its slot; an admin pin has only the global bound.
    return ownerId === null || (await fitsOwnedSlot(executor, request, contract, picture))
  }

  /** Writes the row that names a stored picture. A row that exists is updated to the new bytes. */
  const upsertPicture = async (
    executor: Executor,
    request: StoredItemRequest,
    stat: BlobStat,
    picture: StoredPicture,
    reason: 'hot' | 'pinned',
  ): Promise<void> => {
    await executor
      .insert(s.itemImage)
      .values({
        chainId: request.chainId,
        contract: normalizeContract(request.address),
        tokenNumber: request.tokenNumber.toString(),
        sha256: stat.sha256,
        byteSize: stat.byteSize,
        contentType: picture.mediaType,
        reason,
        lastRequestedAt: new Date(now()),
      })
      .onConflictDoUpdate({
        target: [s.itemImage.chainId, s.itemImage.contract, s.itemImage.tokenNumber],
        set: {
          sha256: stat.sha256,
          byteSize: stat.byteSize,
          contentType: picture.mediaType,
          reason,
          lastRequestedAt: new Date(now()),
        },
      })
  }

  /** Removes the least recently requested hot rows until the count and the bytes are within their bounds. */
  const evictHot = async (): Promise<void> => {
    const bounds = { maxItems: settings.hotMaxItems, maxBytes: settings.hotMaxBytes }
    let totals = await hotTotals()
    while (totals.count > bounds.maxItems || totals.bytes > bounds.maxBytes) {
      const rows = await database
        .select({
          chainId: s.itemImage.chainId,
          contract: s.itemImage.contract,
          tokenNumber: s.itemImage.tokenNumber,
          byteSize: s.itemImage.byteSize,
        })
        .from(s.itemImage)
        .where(eq(s.itemImage.reason, 'hot'))
        .orderBy(asc(s.itemImage.lastRequestedAt))
        .limit(EVICTION_BATCH_ROWS)
      const victims = chooseHotEvictions(
        rows.map((row) => ({ ...row, byteSize: Number(row.byteSize) })),
        totals,
        bounds,
      )
      // No victim means no hot row is left to take (a race with another writer): stop rather than loop.
      if (victims.length === 0) return
      // The reason check keeps this delete to hot rows even if a row changed reason after it was read.
      await database
        .delete(s.itemImage)
        .where(
          and(
            eq(s.itemImage.reason, 'hot'),
            or(...victims.map((victim) => itemRow(victim.chainId, victim.contract, BigInt(victim.tokenNumber)))),
          ),
        )
      totals = {
        count: totals.count - victims.length,
        bytes: totals.bytes - victims.reduce((sum, victim) => sum + victim.byteSize, 0),
      }
      log('item store: evicted %d hot item(s)', victims.length)
    }
  }

  /** Counts a request toward the hot threshold, then stores the picture as hot when it qualifies. */
  const storeHot = async (request: StoredItemRequest, contract: string, picture: StoredPicture): Promise<void> => {
    // The count includes this request. Stored once it is more than the threshold, never at or below it.
    const count = counter.record(`${request.chainId}:${contract}:${request.tokenNumber}`)
    if (count <= settings.hotRequestThreshold) return
    // A picture larger than the whole hot bound would be evicted at once, so it is not stored.
    if (picture.bytes.byteLength > settings.hotMaxBytes) return
    const stat = await store.put(picture.bytes)
    await upsertPicture(database, request, stat, picture, 'hot')
    await evictHot()
  }

  /**
   * Writes a pinned picture only while the pin row still names the owner the offer saw. The row lock serialises this
   * with a release or a re-pin of the contract, and the advisory lock serialises the bounds across contracts, so the
   * checks and the insert see the state they decide on.
   */
  const writeIfStillPinned = (
    request: StoredItemRequest,
    contract: string,
    picture: StoredPicture,
    stat: BlobStat,
    seenOwnerId: string | null,
  ): Promise<PinnedWriteOutcome> =>
    database.transaction(async (tx) => {
      // Bounds the wait for both locks below; a longer wait fails the transaction with 55P03.
      await tx.execute(sql.raw(`set local lock_timeout = ${PINNED_WRITE_LOCK_WAIT_MS}`))
      await tx.execute(sql`select pg_advisory_xact_lock(${PINNED_WRITE_LOCK_KEY})`)
      const [pin] = await tx
        .select({ ownerId: s.itemPinnedContract.ownerId })
        .from(s.itemPinnedContract)
        .where(and(eq(s.itemPinnedContract.chainId, request.chainId), eq(s.itemPinnedContract.contract, contract)))
        .for('update')
      if (pin === undefined || pin.ownerId !== seenOwnerId) return 'unpinned'
      if (!(await pinnedRoomFor(tx, request, contract, picture, pin.ownerId))) return 'full'
      await upsertPicture(tx, request, stat, picture, 'pinned')
      return 'stored'
    })

  const storeOffered = async (request: StoredItemRequest, picture: StoredPicture): Promise<void> => {
    const contract = normalizeContract(request.address)
    const pin = await pinOwnerOf(request.chainId, contract)
    if (pin === undefined) return storeHot(request, contract, picture)
    // A full pin is refused here, before any bytes are written. The locked check in `writeIfStillPinned` decides.
    if (!(await pinnedRoomFor(database, request, contract, picture, pin.ownerId))) return
    // The bytes are stored before the row is decided. A refused offer leaves an unreferenced file, which `images gc` removes.
    const outcome = await pinnedWriteGate.run(async () => {
      const stat = await store.put(picture.bytes)
      return writeIfStillPinned(request, contract, picture, stat, pin.ownerId)
    })
    // Too many pinned writes are already running in this process: the picture is served without being stored.
    if (outcome === GATE_FULL) return
    // The pin was released or changed after the lookup, so the picture is now a hot request.
    if (outcome === 'unpinned') return storeHot(request, contract, picture)
    // 'full': a pinned or slot bound refuses the picture, and the request is proxied.
  }

  return {
    async serveStored(request) {
      try {
        const [row] = await database
          .select()
          .from(s.itemImage)
          .where(itemRow(request.chainId, normalizeContract(request.address), request.tokenNumber))
          .limit(1)
        if (!row) return null
        const bytes = await store.get(row.sha256)
        if (!bytes) {
          log('item store: file for a stored item is missing, proxying it')
          return null
        }
        if (needsTouch(row.lastRequestedAt.getTime(), now(), settings.touchIntervalMs)) {
          await database
            .update(s.itemImage)
            .set({ lastRequestedAt: new Date(now()) })
            .where(itemRow(request.chainId, normalizeContract(request.address), request.tokenNumber))
        }
        return { mediaType: row.contentType, bytes }
      } catch (error) {
        log('item store: read failed, proxying the item: %s', String(error))
        return null
      }
    },

    async offer(request, picture) {
      try {
        await storeOffered(request, picture)
      } catch (error) {
        if (isLockTimeout(error)) {
          reportLockTimeout(String(error))
          return
        }
        log('item store: write failed, the picture was served without storing it: %s', String(error))
      }
    },

    async forgetStoredItems({ chainId, contract, tokenNumbers }) {
      const address = normalizeContract(contract)
      const where = tokenNumbers
        ? and(
            contractRows(chainId, address),
            inArray(
              s.itemImage.tokenNumber,
              tokenNumbers.map((tokenNumber) => tokenNumber.toString()),
            ),
          )
        : contractRows(chainId, address)
      const removed = await database.delete(s.itemImage).where(where).returning({ sha256: s.itemImage.sha256 })
      return removed.length
    },

    async pinContract({ chainId, contract, note }) {
      const address = normalizeContract(contract)
      await database
        .insert(s.itemPinnedContract)
        .values({ chainId, contract: address, note })
        .onConflictDoUpdate({
          target: [s.itemPinnedContract.chainId, s.itemPinnedContract.contract],
          // A manual pin takes the row over from configuration, so removing the configuration cannot undo it.
          set: { note, fromConfiguration: false },
        })
      // Stored hot items of the contract become pinned, so eviction can no longer reach them.
      await database.update(s.itemImage).set({ reason: 'pinned' }).where(contractRows(chainId, address))
    },

    async unpinContract({ chainId, contract }) {
      const address = normalizeContract(contract)
      await database
        .delete(s.itemPinnedContract)
        .where(and(eq(s.itemPinnedContract.chainId, chainId), eq(s.itemPinnedContract.contract, address)))
      const demoted = await database
        .update(s.itemImage)
        .set({ reason: 'hot' })
        .where(and(contractRows(chainId, address), eq(s.itemImage.reason, 'pinned')))
        .returning({ sha256: s.itemImage.sha256 })
      await evictHot()
      return demoted.length
    },

    async releaseOwnedPin({ chainId, contract, ownerId }) {
      const address = normalizeContract(contract)
      const released = await database.transaction(async (tx) => {
        const deleted = await tx
          .delete(s.itemPinnedContract)
          .where(
            and(
              eq(s.itemPinnedContract.chainId, chainId),
              eq(s.itemPinnedContract.contract, address),
              eq(s.itemPinnedContract.ownerId, ownerId),
            ),
          )
          .returning({ contract: s.itemPinnedContract.contract })
        if (deleted.length === 0) return false
        await tx
          .update(s.itemImage)
          .set({ reason: 'hot' })
          .where(and(contractRows(chainId, address), eq(s.itemImage.reason, 'pinned')))
        return true
      })
      if (released) await evictHot()
      return released
    },

    async listPinnedContracts() {
      return database.select().from(s.itemPinnedContract).orderBy(s.itemPinnedContract.pinnedAt)
    },
  }
}

let shared: ItemStore | undefined

/**
 * The process's item store, built from configuration on first use.
 *
 * @returns The shared store.
 */
export function itemStore(): ItemStore {
  shared ??= createItemStore({
    database: getDrizzle(),
    store: getImageStore(),
    now: Date.now,
    settings: {
      hotRequestThreshold: config.itemHotRequestThreshold,
      hotWindowMs: config.itemHotWindowMinutes * 60 * 1000,
      hotMaxItems: config.itemHotMaxItems,
      hotMaxBytes: config.itemHotMaxBytes,
      pinnedMaxItems: config.itemPinnedMaxItems,
      slotItemCap: config.billing.slotItemCap,
      slotByteCap: config.billing.slotByteCap,
      touchIntervalMs: ITEM_TOUCH_INTERVAL_MS,
    },
  })
  return shared
}
