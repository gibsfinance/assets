/**
 * @module db/gateway-scores
 * Loads and saves the IPFS gateway scores (`@gibs/utils` `gateway-score.ts`) in `ipfs_gateway_score`, so a gateway
 * that keeps refusing stays paused from one collection pass to the next. The row mapping is pure; the queries are thin.
 *
 * Neither helper that touches the database throws. A failed load starts the pass with no scores, and a failed save is
 * logged and the pass carries on, as a failed pass record is.
 */
import { sql } from 'drizzle-orm'
import type { GatewayScores, GatewayStats } from '@gibs/utils/gateway-score'
import { getDrizzle } from './drizzle'
import * as s from './schema'

type GatewayScoreRow = typeof s.ipfsGatewayScore.$inferSelect

/**
 * Reads one stored row as the scorer's state for that gateway.
 *
 * @param row The stored row.
 * @returns The gateway's stats, with a pause time of 0 when the row has none.
 */
export const statsFromRow = (row: GatewayScoreRow): GatewayStats => ({
  refusalsInRow: row.refusalsInRow,
  pauseMs: row.pauseMs,
  pausedUntilMs: row.pausedUntil ? row.pausedUntil.getTime() : 0,
  reliability: row.reliability,
  updatedAtMs: row.updatedAt.getTime(),
  averageMs: row.averageMs,
  servedCount: row.servedCount,
  refusedCount: row.refusedCount,
})

/**
 * Turns stored rows into the scorer's state, keyed by origin.
 *
 * @param rows The stored rows.
 * @returns The state of every gateway that has a row.
 */
export const gatewayScoresFromRows = (rows: GatewayScoreRow[]): GatewayScores =>
  Object.fromEntries(rows.map((row) => [row.origin, statsFromRow(row)]))

/**
 * Turns the scorer's state into rows, one per gateway. A pause time of 0 becomes a null.
 *
 * @param scores The state of every gateway.
 * @returns One row per gateway origin.
 */
export const gatewayScoreRowsOf = (scores: GatewayScores) =>
  Object.entries(scores).map(([origin, stats]) => ({
    origin,
    refusalsInRow: stats.refusalsInRow,
    pauseMs: stats.pauseMs,
    pausedUntil: stats.pausedUntilMs === 0 ? null : new Date(stats.pausedUntilMs),
    reliability: stats.reliability,
    updatedAt: new Date(stats.updatedAtMs),
    averageMs: stats.averageMs,
    servedCount: stats.servedCount,
    refusedCount: stats.refusedCount,
  }))

/** Reads every stored gateway score. */
export const loadGatewayScores = async (): Promise<GatewayScores> =>
  gatewayScoresFromRows(await getDrizzle().select().from(s.ipfsGatewayScore))

/**
 * Writes every gateway's state, replacing the stored row of each gateway it names. Gateways it does not name keep
 * their rows, so a process that learned about one gateway cannot erase another's pause.
 *
 * @param scores The state to write.
 */
export const saveGatewayScores = async (scores: GatewayScores): Promise<void> => {
  const rows = gatewayScoreRowsOf(scores)
  if (rows.length === 0) return
  const table = s.ipfsGatewayScore
  await getDrizzle()
    .insert(table)
    .values(rows)
    .onConflictDoUpdate({
      target: table.origin,
      set: {
        refusalsInRow: sql`excluded.refusals_in_row`,
        pauseMs: sql`excluded.pause_ms`,
        pausedUntil: sql`excluded.paused_until`,
        reliability: sql`excluded.reliability`,
        updatedAt: sql`excluded.updated_at`,
        averageMs: sql`excluded.average_ms`,
        servedCount: sql`excluded.served_count`,
        refusedCount: sql`excluded.refused_count`,
      },
    })
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * Loads the stored scores into a store at the start of a pass. Never throws.
 *
 * @param store The store to fill.
 * @param options.log Writes one line of operator output.
 */
export const restoreGatewayScores = async (
  store: { replace: (scores: GatewayScores) => void },
  options: { log: (text: string) => void },
): Promise<void> => {
  try {
    store.replace(await loadGatewayScores())
  } catch (error) {
    options.log(`gateway scores not loaded, this pass starts with none: ${messageOf(error)}`)
  }
}

/**
 * Saves a store's scores at the end of a pass. Never throws.
 *
 * @param store The store to read.
 * @param options.log Writes one line of operator output.
 */
export const persistGatewayScores = async (
  store: { snapshot: () => GatewayScores },
  options: { log: (text: string) => void },
): Promise<void> => {
  try {
    await saveGatewayScores(store.snapshot())
  } catch (error) {
    options.log(`gateway scores not saved, the pass is unaffected: ${messageOf(error)}`)
  }
}
