/**
 * @module billing/charge
 * The pure decisions of the daily charge: what one pinned contract costs for a UTC day, and when an account's
 * grace period has run out. Nothing here reads or writes storage; `daily-charge.ts` does that.
 */

/** Micro-dollars in one dollar. Every ledger amount is whole micro-dollars. */
export const MICRO_DOLLARS_PER_DOLLAR = 1_000_000

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The UTC calendar day a moment falls on.
 *
 * @param now The moment.
 * @returns The day as `YYYY-MM-DD`.
 */
export const utcDay = (now: Date): string => now.toISOString().slice(0, 10)

/**
 * How many days the UTC month of a moment has.
 *
 * @param now The moment.
 * @returns 28 to 31.
 */
export const daysInUtcMonth = (now: Date): number =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate()

/**
 * What one pinned contract costs for one UTC day: the monthly slot price over the days of that month.
 *
 * @param input The monthly slot price in dollars, and the moment whose month sets the day count.
 * @returns The daily cost in whole micro-dollars.
 */
export const dailyContractCostMicroDollars = ({
  slotMonthlyDollars,
  now,
}: {
  slotMonthlyDollars: number
  now: Date
}): number => Math.round((slotMonthlyDollars * MICRO_DOLLARS_PER_DOLLAR) / daysInUtcMonth(now))

/** What the grace rule decides after a charge: when grace started (null when it is clear), and whether to release pins. */
export type GraceDecision = { graceStartedAt: Date | null; release: boolean }

/**
 * Decides an account's grace state. A positive balance clears grace. A balance at or below zero starts grace
 * the first time it is seen; once grace has lasted `graceDays` the account's pins are released. The start is
 * kept while the balance stays at or below zero, so the period counts from when it first ran out.
 *
 * @param input The balance now, when grace started (if it did), the moment, and the grace length in days.
 * @returns The grace start to store, and whether the account's pins are released now.
 */
export const decideGrace = ({
  balanceMicroDollars,
  graceStartedAt,
  now,
  graceDays,
}: {
  balanceMicroDollars: number
  graceStartedAt: Date | null
  now: Date
  graceDays: number
}): GraceDecision => {
  if (balanceMicroDollars > 0) return { graceStartedAt: null, release: false }
  if (graceStartedAt === null) return { graceStartedAt: now, release: false }
  const release = now.getTime() - graceStartedAt.getTime() >= graceDays * DAY_MS
  return { graceStartedAt, release }
}
