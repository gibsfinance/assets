/**
 * @module item-image/item-store
 * Keeps the sanitized pictures of hot and pinned items in the image store, and answers from there before the
 * chain or the metadata is asked again.
 *
 * - Hot: an item asked for more than `hotRequestThreshold` times within `hotWindowMs` is stored. Hot storage keeps
 *   `hotMaxItems` pictures and evicts the least recently requested first.
 * - Pinned: every item of a pinned contract is stored on its first request, and never evicted. Pinned storage has
 *   its own bound, `pinnedMaxItems`; past it a new pinned picture is not stored, and the request is proxied.
 *
 * Stored files are left in the image store when a row goes; `images gc` removes them once no row names them.
 */
import { and, eq, inArray, sql } from 'drizzle-orm'
import config from '../../config'
import { getDrizzle, type DrizzleDB } from '../db/drizzle'
import * as s from '../db/schema'
import { getImageStore, type BlobStore } from '../image-store'
import { log } from '../logger'
import type { ItemImageRequest } from './item-image'

/** An item request with its token number. Collection pictures have none and are never stored. */
export type StoredItemRequest = ItemImageRequest & { tokenNumber: bigint }
import { createRequestCounter } from './request-counter'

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
  pinnedMaxItems: number
}

/** What {@link createItemStore} needs. Tests pass fakes. */
export interface ItemStoreDependencies {
  database: DrizzleDB
  store: BlobStore
  now: () => number
  settings: ItemStoreSettings
}

/** A contract whose items are stored and never evicted. */
export interface PinnedContract {
  chainId: number
  contract: string
  pinnedAt: Date
  ownerId: string | null
  note: string | null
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
 * How many hot items must go to bring the hot count within its bound.
 *
 * @param hotCount Hot items stored now.
 * @param maxItems The hot bound.
 * @returns The number to evict; zero when the store is within bound.
 */
export function hotExcess(hotCount: number, maxItems: number): number {
  return Math.max(0, hotCount - maxItems)
}

/**
 * Build the item store over the given database, image store, clock and limits.
 *
 * @param dependencies See {@link ItemStoreDependencies}.
 * @returns The store.
 */
export function createItemStore({ database, store, now, settings }: ItemStoreDependencies): ItemStore {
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
  const countWithReason = async (reason: 'hot' | 'pinned'): Promise<number> => {
    const [row] = await database
      .select({ count: sql<number>`count(*)::int` })
      .from(s.itemImage)
      .where(eq(s.itemImage.reason, reason))
    return row.count
  }

  const isPinned = async (chainId: number, contract: string): Promise<boolean> => {
    const rows = await database
      .select({ contract: s.itemPinnedContract.contract })
      .from(s.itemPinnedContract)
      .where(and(eq(s.itemPinnedContract.chainId, chainId), eq(s.itemPinnedContract.contract, contract)))
      .limit(1)
    return rows.length > 0
  }

  /** Writes the bytes to the image store, then the row that names them. A row that exists is updated to the new bytes. */
  const writePicture = async (
    request: StoredItemRequest,
    picture: StoredPicture,
    reason: 'hot' | 'pinned',
  ): Promise<void> => {
    const contract = normalizeContract(request.address)
    const stat = await store.put(picture.bytes)
    const tokenNumber = request.tokenNumber.toString()
    await database
      .insert(s.itemImage)
      .values({
        chainId: request.chainId,
        contract,
        tokenNumber,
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

  /** Removes the least recently requested hot items beyond the hot bound. Pinned rows are never candidates. */
  const evictHot = async (): Promise<void> => {
    const excess = hotExcess(await countWithReason('hot'), settings.hotMaxItems)
    if (excess === 0) return
    const key = sql`${s.itemImage.chainId}, ${s.itemImage.contract}, ${s.itemImage.tokenNumber}`
    await database.execute(
      sql`DELETE FROM ${s.itemImage} WHERE ${s.itemImage.reason} = 'hot' AND (${key}) IN (SELECT ${key} FROM ${s.itemImage} WHERE ${s.itemImage.reason} = 'hot' ORDER BY ${s.itemImage.lastRequestedAt} ASC LIMIT ${excess})`,
    )
    log('item store: evicted %d hot item(s)', excess)
  }

  const storeOffered = async (request: StoredItemRequest, picture: StoredPicture): Promise<void> => {
    const contract = normalizeContract(request.address)
    if (await isPinned(request.chainId, contract)) {
      if ((await countWithReason('pinned')) >= settings.pinnedMaxItems) return
      await writePicture(request, picture, 'pinned')
      return
    }
    // The count includes this request. Stored once it is more than the threshold, never at or below it.
    const count = counter.record(`${request.chainId}:${contract}:${request.tokenNumber}`)
    if (count <= settings.hotRequestThreshold) return
    await writePicture(request, picture, 'hot')
    await evictHot()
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
        await database
          .update(s.itemImage)
          .set({ lastRequestedAt: new Date(now()) })
          .where(itemRow(request.chainId, normalizeContract(request.address), request.tokenNumber))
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
          set: { note },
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
      pinnedMaxItems: config.itemPinnedMaxItems,
    },
  })
  return shared
}
