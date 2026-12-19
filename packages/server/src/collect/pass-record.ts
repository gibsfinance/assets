/**
 * @module collect/pass-record
 * Records each collection pass, so the stats endpoint can say whether the last pass failed or is
 * overdue. A pass that failed used to show only in container logs; this puts it in `collect_pass`.
 *
 * Writing the record never fails a pass. A write that throws is logged once and the pass carries on.
 * The record holds provider keys, times, counts and fixed reason words only. Error messages and URLs never reach it,
 * because RPC error text can carry an address with an API key in its path.
 */
import type { IpfsStepOutcome } from '../ipfs/after-collection'
import type { FailureReason } from './failure-reason'

/** The IPFS outcome of each publishing step, as stored and as served. */
export type CollectPassIpfs = { lists: IpfsStepOutcome; images: IpfsStepOutcome }

/** Why each failed provider failed, by provider key. Fixed words only, never error text. */
export type FailureReasons = Record<string, FailureReason>

/** What one pass knows when it ends. */
export type CollectPassRecord = {
  startedAt: Date
  endedAt: Date
  /** The pause after a pass, from `COLLECT_INTERVAL_SECONDS`, or null when that is not set. */
  intervalSeconds: number | null
  failedProviders: string[]
  /** Why each failed provider failed, by provider key. */
  failureReasons: FailureReasons
  /** True when the pass stopped before every provider ran. */
  crashed: boolean
  ipfs: CollectPassIpfs
}

/** What `collect.main` reports: the providers whose collection threw, and why. */
export type CollectPassResult = { failedProviders: string[]; failureReasons: FailureReasons }

/** The least slack after the next run was due before a pass counts as overdue. It covers the next pass's own run time. */
export const COLLECTION_OVERDUE_MARGIN_MS = 60 * 60 * 1000

/**
 * Reads `COLLECT_INTERVAL_SECONDS`. A value that is not a whole number of at least one is treated as unset.
 *
 * @param value The raw environment value.
 * @returns The interval in seconds, or null.
 */
export const intervalSecondsFrom = (value: string | undefined): number | null => {
  const seconds = Number(value)
  return Number.isInteger(seconds) && seconds > 0 ? seconds : null
}

/**
 * Says whether the next pass is late. The next pass starts an interval after this one ended, and its record
 * is written only when it ends, so the slack must cover a whole pass: the larger of the margin and twice
 * this pass's own duration.
 *
 * @returns True or false, or null when no interval is recorded, because lateness cannot be judged.
 */
export const isCollectionOverdue = (
  pass: { startedAt: Date; endedAt: Date; intervalSeconds: number | null },
  now: Date,
): boolean | null => {
  if (pass.intervalSeconds === null) return null
  const slack = Math.max(COLLECTION_OVERDUE_MARGIN_MS, 2 * (pass.endedAt.getTime() - pass.startedAt.getTime()))
  return now.getTime() > pass.endedAt.getTime() + pass.intervalSeconds * 1000 + slack
}

/** The stored pass, as `GET /stats/collection` serves it. */
export const collectionStatusOf = (
  pass: {
    startedAt: Date
    endedAt: Date
    intervalSeconds: number | null
    failedProviders: string[]
    failureReasons: FailureReasons
    crashed: boolean
    ipfs: CollectPassIpfs
  },
  now: Date,
) => ({
  startedAt: pass.startedAt,
  endedAt: pass.endedAt,
  intervalSeconds: pass.intervalSeconds,
  overdue: isCollectionOverdue(pass, now),
  crashed: pass.crashed,
  failedProviders: pass.failedProviders,
  failureReasons: pass.failureReasons,
  ipfs: pass.ipfs,
})

/**
 * Writes the pass record. Never throws: a failed write is logged once, and the pass is unaffected.
 *
 * @param record What the pass knows when it ends.
 * @param options `write` stores the record; `log` writes one line of operator output.
 */
export const recordCollectPass = async (
  record: CollectPassRecord,
  options: { write: (record: CollectPassRecord) => Promise<void>; log: (text: string) => void },
): Promise<void> => {
  try {
    await options.write(record)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    options.log(`collection pass not recorded, the pass is unaffected: ${message}`)
  }
}
