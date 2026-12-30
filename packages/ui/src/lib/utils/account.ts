/**
 * @module utils/account
 * Pure helpers for the billing page: money formatting, spend and days remaining, top-up input checks,
 * and the messages a failed request shows.
 */
import { RequestFailure, WalletMissingError, type LedgerRow } from '../account/account-api'
import type { UsageDay } from '../account/pins-api'

/** Micro-dollars in one dollar. USDC has six decimals, so the server counts in micro-dollars. */
export const MICRO_DOLLARS_PER_DOLLAR = 1_000_000

/** Micro-dollars in one cent. A cost under this rounds to zero at cent precision. */
const MICRO_DOLLARS_PER_CENT = 10_000

/** Smallest top-up in dollars that the server accepts. */
export const TOP_UP_MIN_DOLLARS = 1

/** Largest top-up in dollars that the server accepts. */
export const TOP_UP_MAX_DOLLARS = 1000

/** One day in milliseconds, the window for "spent in the last 24 hours". */
const DAY_MS = 24 * 60 * 60 * 1000

/** Whole dollars or dollars with one or two decimal places, with no sign and no exponent. */
const DOLLAR_AMOUNT_PATTERN = /^\d+(\.\d{1,2})?$/

/**
 * Formats micro-dollars as US dollars.
 *
 * @param microDollars - The amount in micro-dollars.
 * @returns For example `$12.50`, or `-$0.10` for a charge.
 */
export const formatDollars = (microDollars: number): string =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(microDollars / MICRO_DOLLARS_PER_DOLLAR)

/**
 * Formats a cost, such as a daily pin cost, so a real cost never reads as zero.
 *
 * @param microDollars - The cost in micro-dollars.
 * @returns `< $0.01` for a positive cost under one cent, otherwise the dollar amount.
 */
export const formatCost = (microDollars: number): string =>
  microDollars > 0 && microDollars < MICRO_DOLLARS_PER_CENT ? '< $0.01' : formatDollars(microDollars)

/**
 * Totals the charges (negative rows) made in the day before `nowMs`. Top-ups are not spending.
 *
 * @param rows - Ledger rows.
 * @param nowMs - The current time in milliseconds since the epoch.
 * @returns The spend as a positive number of micro-dollars.
 */
export const spentLastDayMicroDollars = (rows: readonly LedgerRow[], nowMs: number): number =>
  rows.reduce((total, row) => {
    const isCharge = row.amountMicroDollars < 0 && nowMs - Date.parse(row.createdAt) <= DAY_MS
    return isCharge ? total - row.amountMicroDollars : total
  }, 0)

/**
 * How many days the balance lasts at the spend rate.
 *
 * @param balanceMicroDollars - The balance in micro-dollars.
 * @param spentPerDayMicroDollars - The spend per day in micro-dollars.
 * @returns The number of days, or null when nothing is spent (there is no rate to divide by).
 */
export const daysRemaining = (balanceMicroDollars: number, spentPerDayMicroDollars: number): number | null =>
  spentPerDayMicroDollars > 0 ? balanceMicroDollars / spentPerDayMicroDollars : null

/**
 * The usage rows from the first day with a balance or a charge, so a chart starts where the account's history does.
 *
 * @param days - Usage rows, oldest first.
 * @returns The rows from the first active day on, or no rows when the account has never been active.
 */
export const daysSinceFirstActivity = (days: readonly UsageDay[]): readonly UsageDay[] => {
  const firstActive = days.findIndex((day) => day.balanceMicroDollars > 0 || day.chargedMicroDollars > 0)
  return firstActive === -1 ? [] : days.slice(firstActive)
}

/**
 * Reads a top-up amount typed by a person, with the same rules the server applies.
 *
 * @param input - The text in the amount field.
 * @returns The amount in dollars, or null when it is not a whole-cent amount from the minimum to the maximum.
 */
export const parseTopUpDollars = (input: string): number | null => {
  const trimmed = input.trim()
  if (!DOLLAR_AMOUNT_PATTERN.test(trimmed)) return null
  const dollars = Number(trimmed)
  if (dollars < TOP_UP_MIN_DOLLARS || dollars > TOP_UP_MAX_DOLLARS) return null
  return dollars
}

/**
 * The sentence a person reads when an account action fails.
 *
 * @param error - What the failed request threw.
 * @returns A sentence that says what to do next.
 */
export const describeAccountError = (error: unknown): string => {
  if (error instanceof WalletMissingError)
    return 'No wallet was found in this browser. Install a wallet, then try again.'
  if (error instanceof RequestFailure && error.status === 401)
    return 'Your wallet signature was refused or your session expired. Sign in again.'
  if (error instanceof RequestFailure && error.status === 402)
    return 'The payment was not completed. No credit was added.'
  return 'Something went wrong. Try again.'
}
