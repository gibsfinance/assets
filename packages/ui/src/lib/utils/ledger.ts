/**
 * @module utils/ledger
 * Pure helpers for the ledger: reading a chain from its CAIP-2 name, and grouping rows by the day they happened.
 */
import type { LedgerRow } from '../account/account-api'

/** One day of ledger rows, in the order the server sent them (newest first). */
export type LedgerDay = { day: string; rows: LedgerRow[] }

/** Matches a CAIP-2 name for an EVM chain, such as `eip155:8453`. */
const CAIP_CHAIN_PATTERN = /^eip155:(\d+)$/

/**
 * @param chain - The chain name the ledger stores, or null for a charge.
 * @returns The numeric chain id, or null when there is no chain or the name is not an EVM one.
 */
export const chainIdFromCaip = (chain: string | null): number | null => {
  const match = CAIP_CHAIN_PATTERN.exec(chain ?? '')
  return match === null ? null : Number(match[1])
}

/**
 * @param createdAt - The row's time as an ISO string.
 * @returns The viewer's local calendar day as `YYYY-MM-DD`, so a day groups by the viewer's own date.
 */
const localDayKey = (createdAt: string): string => new Date(createdAt).toLocaleDateString('en-CA')

/**
 * Groups rows by local day, keeping the order the server sent.
 *
 * @param rows - Ledger rows, newest first.
 * @returns One group per day, in the same order.
 */
export const groupLedgerByDay = (rows: readonly LedgerRow[]): LedgerDay[] =>
  rows.reduce<LedgerDay[]>((groups, row) => {
    const day = localDayKey(row.createdAt)
    const last = groups[groups.length - 1]
    if (last?.day === day) return [...groups.slice(0, -1), { day, rows: [...last.rows, row] }]
    return [...groups, { day, rows: [row] }]
  }, [])

/**
 * @param day - A `YYYY-MM-DD` local day from `groupLedgerByDay`.
 * @returns A readable day such as `Sat, Dec 26`.
 */
export const formatLedgerDay = (day: string): string =>
  new Date(`${day}T00:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
