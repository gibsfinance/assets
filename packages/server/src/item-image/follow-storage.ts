/**
 * @module item-image/follow-storage
 * The database side of `follow.ts`: the configuration pins, the stored-item check and the prewarm cursor, over Drizzle.
 */
import { and, eq } from 'drizzle-orm'
import { type DrizzleDB } from '../db/drizzle'
import * as s from '../db/schema'
import type { FollowedContract } from './follow-config'
import type { FollowStorage } from './follow'
import type { ItemStandard } from './standards'

/** One prewarm cursor as the operator command shows it. */
export interface FollowProgressRow {
  chainId: number
  contract: string
  cursor: string
}

/**
 * The follow storage over a database.
 *
 * @param database The database.
 * @returns The storage the rules use.
 */
export function drizzleFollowStorage(database: DrizzleDB): FollowStorage {
  const pinRow = (target: FollowedContract) =>
    and(eq(s.itemPinnedContract.chainId, target.chainId), eq(s.itemPinnedContract.contract, target.contract))
  const progressRow = (target: FollowedContract) =>
    and(eq(s.itemFollowProgress.chainId, target.chainId), eq(s.itemFollowProgress.contract, target.contract))
  return {
    async pinFor(target) {
      const [row] = await database
        .select({ fromConfiguration: s.itemPinnedContract.fromConfiguration, standard: s.itemPinnedContract.standard })
        .from(s.itemPinnedContract)
        .where(pinRow(target))
        .limit(1)
      if (!row) return undefined
      return { fromConfiguration: row.fromConfiguration, standard: row.standard as ItemStandard | null }
    },
    async insertConfiguredPin({ chainId, contract, standard }) {
      await database
        .insert(s.itemPinnedContract)
        .values({ chainId, contract, standard, fromConfiguration: true })
        .onConflictDoNothing()
    },
    async configuredContracts() {
      return database
        .select({ chainId: s.itemPinnedContract.chainId, contract: s.itemPinnedContract.contract })
        .from(s.itemPinnedContract)
        .where(eq(s.itemPinnedContract.fromConfiguration, true))
    },
    async isItemStored(target, tokenNumber) {
      const rows = await database
        .select({ tokenNumber: s.itemImage.tokenNumber })
        .from(s.itemImage)
        .where(
          and(
            eq(s.itemImage.chainId, target.chainId),
            eq(s.itemImage.contract, target.contract),
            eq(s.itemImage.tokenNumber, tokenNumber.toString()),
          ),
        )
        .limit(1)
      return rows.length > 0
    },
    async readCursor(target) {
      const [row] = await database
        .select({ cursor: s.itemFollowProgress.cursor })
        .from(s.itemFollowProgress)
        .where(progressRow(target))
        .limit(1)
      return BigInt(row?.cursor ?? '0')
    },
    async writeCursor(target, cursor) {
      await database
        .insert(s.itemFollowProgress)
        .values({ ...target, cursor: cursor.toString() })
        .onConflictDoUpdate({
          target: [s.itemFollowProgress.chainId, s.itemFollowProgress.contract],
          set: { cursor: cursor.toString() },
        })
    },
    async forgetCursor(target) {
      await database.delete(s.itemFollowProgress).where(progressRow(target))
    },
  }
}

/**
 * Every prewarm cursor, for the operator command.
 *
 * @param database The database.
 * @returns The rows.
 */
export async function listFollowProgress(database: DrizzleDB): Promise<FollowProgressRow[]> {
  return database.select().from(s.itemFollowProgress)
}
