/**
 * @module billing/pins
 * What an account does with its pinned contracts: list them, preview one, pin one, unpin one, and read its
 * usage by day. The rules are plain functions over an injected store, so they are tested without Postgres;
 * `pin-store.ts` is the production store.
 */
import type { LedgerRow } from './store'

const DAY_MS = 24 * 60 * 60 * 1000

/** A pinned contract, named by its chain and lower-case address. */
export type ContractKey = { chainId: number; contract: string }

/** One contract an account pinned, with what it stores now. */
export type OwnedPin = ContractKey & {
  standard: string | null
  pinnedAt: Date
  itemsStored: number
  bytesStored: number
}

/** Storage for pins. `pin-store.ts` implements it on Postgres. */
export type PinStore = {
  /** The owner of a pinned contract (null for an owner-less pin), or undefined when the contract is not pinned. */
  findPinOwner: (key: ContractKey) => Promise<string | null | undefined>
  /** The contracts one account pinned, oldest first. */
  listOwnedPins: (walletAddress: string) => Promise<OwnedPin[]>
  /** Pins a contract for one account. False when the contract is already pinned by anyone. */
  insertOwnedPin: (input: ContractKey & { walletAddress: string; standard: string; now: Date }) => Promise<boolean>
}

/** Ways a pin request can end. */
export type PinCreateOutcome =
  | { outcome: 'created'; standard: string }
  | { outcome: 'already-pinned' }
  | { outcome: 'not-a-token-contract' }
  | { outcome: 'insufficient-credit' }

/**
 * Pins a contract for an account. The checks run in order: already pinned (409), balance covers one day (409),
 * then the item standard (422). The balance check comes before the chain read, so an unfunded request costs no
 * chain call.
 *
 * @param input The store, the standard detection, the account, the balance and the daily cost of one contract.
 * @returns What happened.
 */
export const createOwnedPin = async ({
  store,
  detectStandard,
  key,
  walletAddress,
  balanceMicroDollars,
  dailyMicroDollars,
  now,
}: {
  store: PinStore
  detectStandard: (key: ContractKey) => Promise<string | null>
  key: ContractKey
  walletAddress: string
  balanceMicroDollars: number
  dailyMicroDollars: number
  now: Date
}): Promise<PinCreateOutcome> => {
  if ((await store.findPinOwner(key)) !== undefined) return { outcome: 'already-pinned' }
  if (balanceMicroDollars < dailyMicroDollars) return { outcome: 'insufficient-credit' }
  const standard = await detectStandard(key)
  if (standard === null) return { outcome: 'not-a-token-contract' }
  const inserted = await store.insertOwnedPin({ ...key, walletAddress, standard, now })
  return inserted ? { outcome: 'created', standard } : { outcome: 'already-pinned' }
}

/**
 * Removes an account's own pin. A contract that another account or the owner pinned is not found here, so
 * one account cannot see or remove another's pin.
 *
 * @param input The store, the release that demotes the contract's items, the account and the contract.
 * @returns `deleted`, or `not-found` when this account does not own the pin.
 */
export const deleteOwnedPin = async ({
  store,
  releasePin,
  key,
  walletAddress,
}: {
  store: PinStore
  releasePin: (key: ContractKey) => Promise<void>
  key: ContractKey
  walletAddress: string
}): Promise<'deleted' | 'not-found'> => {
  if ((await store.findPinOwner(key)) !== walletAddress) return 'not-found'
  await releasePin(key)
  return 'deleted'
}

/** One stored day of usage, as `usage_daily` keeps it. */
export type UsageRow = {
  day: string
  amountChargedMicroDollars: number
  contractsPinned: number
  itemsStored: number
  bytesStored: number
}

/** One day of the usage answer. `balanceMicroDollars` is the balance at the end of that UTC day. */
export type UsageDay = {
  day: string
  chargedMicroDollars: number
  contractsPinned: number
  itemsStored: number
  bytesStored: number
  balanceMicroDollars: number
}

/**
 * The UTC day a number of days before a moment falls on.
 *
 * @param now The moment.
 * @param offsetDays Days to go back; 0 is the day of `now`.
 * @returns The day as `YYYY-MM-DD`.
 */
export const utcDayOffset = (now: Date, offsetDays: number): string =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - offsetDays)).toISOString().slice(0, 10)

/**
 * The usage answer: one entry per UTC day, oldest first, for the last `days` days including today. A day with no
 * charge reads as zero. The balance is the sum of every ledger row made before the day ended.
 *
 * @param input The day count, the moment, the account's ledger rows and its stored usage.
 * @returns One entry per day.
 */
export const usageDays = ({
  days,
  now,
  ledger,
  usage,
}: {
  days: number
  now: Date
  ledger: Pick<LedgerRow, 'amountMicroDollars' | 'createdAt'>[]
  usage: UsageRow[]
}): UsageDay[] => {
  const usageByDay = new Map(usage.map((row) => [row.day, row]))
  return Array.from({ length: days }, (_unused, index) => {
    const day = utcDayOffset(now, days - 1 - index)
    const dayEnd = new Date(`${day}T00:00:00.000Z`).getTime() + DAY_MS
    const row = usageByDay.get(day)
    const balanceMicroDollars = ledger
      .filter((entry) => entry.createdAt.getTime() < dayEnd)
      .reduce((total, entry) => total + entry.amountMicroDollars, 0)
    return {
      day,
      chargedMicroDollars: row?.amountChargedMicroDollars ?? 0,
      contractsPinned: row?.contractsPinned ?? 0,
      itemsStored: row?.itemsStored ?? 0,
      bytesStored: row?.bytesStored ?? 0,
      balanceMicroDollars,
    }
  })
}

/** Remembers how many pin requests each account made in the current window. */
export type PinRateLimiter = { take: (walletAddress: string) => boolean }

/**
 * A fixed-window limit on pin requests, per account. Pin creation costs a chain read, so it is limited.
 * shortcut: windows are never pruned (one small entry per signed-in account); add a sweep if accounts reach the
 * tens of thousands.
 *
 * @param options The clock, the most requests per window, and the window length in milliseconds.
 * @returns A limiter; `take` spends one request and answers whether it was allowed.
 */
export const createPinRateLimiter = ({
  now,
  limit,
  windowMs,
}: {
  now: () => number
  limit: number
  windowMs: number
}): PinRateLimiter => {
  const windows = new Map<string, { count: number; windowStart: number }>()
  return {
    take: (walletAddress) => {
      const at = now()
      const current = windows.get(walletAddress)
      if (current === undefined || at - current.windowStart >= windowMs) {
        windows.set(walletAddress, { count: 1, windowStart: at })
        return true
      }
      if (current.count >= limit) return false
      current.count += 1
      return true
    },
  }
}
