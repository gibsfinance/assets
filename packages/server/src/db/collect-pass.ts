/**
 * @module db/collect-pass
 * Reads and writes the `collect_pass` table: one row per collection pass (see `collect/pass-record.ts`).
 */
import { desc } from 'drizzle-orm'
import type { CollectPassRecord } from '../collect/pass-record'
import { getDrizzle } from './drizzle'
import * as s from './schema'

/** Stores one finished pass. */
export const insertCollectPass = async (record: CollectPassRecord): Promise<void> => {
  await getDrizzle().insert(s.collectPass).values(record)
}

/**
 * Reads the latest pass by its end time.
 *
 * @returns The latest pass, or null when none has been recorded.
 */
export const latestCollectPass = async () => {
  const [row] = await getDrizzle().select().from(s.collectPass).orderBy(desc(s.collectPass.endedAt)).limit(1)
  return row ?? null
}
