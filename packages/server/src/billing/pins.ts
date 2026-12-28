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
  name: string | null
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
  /**
   * Pins a contract for one account and charges its first day. The store counts the account's pins and checks its
   * balance in the same transaction that inserts the pin, under a lock on the account.
   */
  insertOwnedPin: (input: ContractKey & PinInsertInput) => Promise<PinInsertOutcome>
}

/** What `insertOwnedPin` writes: the account, the detected standard, the moment and one day's cost. */
export type PinInsertInput = {
  walletAddress: string
  standard: string
  name: string | null
  now: Date
  dailyMicroDollars: number
}

/** What the store answers: pinned, already pinned by anyone, or the balance does not cover one more day. */
export type PinInsertOutcome = 'created' | 'already-pinned' | 'insufficient-credit'

/** Ways a pin request can end. */
export type PinCreateOutcome =
  | { outcome: 'created'; standard: string; name: string | null }
  | { outcome: 'already-pinned' }
  | { outcome: 'not-a-token-contract' }
  | { outcome: 'insufficient-credit' }

/**
 * Pins a contract for an account. The checks run in order: already pinned (409), balance covers one day (409; an
 * early refusal that costs no chain call), then the item standard (422). The store then checks the balance again,
 * for one day per pin the account owns after this one, under a lock, so two parallel requests cannot both pass.
 *
 * @param input The store, the standard detection, the account, the balance and the daily cost of one contract.
 * @returns What happened.
 */
export const createOwnedPin = async ({
  store,
  detectStandard,
  detectName,
  key,
  walletAddress,
  balanceMicroDollars,
  dailyMicroDollars,
  now,
}: {
  store: PinStore
  detectStandard: (key: ContractKey) => Promise<string | null>
  /** Reads the contract's name once, when the pin is made; the pin list reads the stored name. */
  detectName: (key: ContractKey) => Promise<string | null>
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
  const name = await detectName(key)
  const outcome = await store.insertOwnedPin({ ...key, walletAddress, standard, name, now, dailyMicroDollars })
  return outcome === 'created' ? { outcome, standard, name } : { outcome }
}

/** A pinned contract named by the account that owns it. */
export type OwnedContractKey = ContractKey & { walletAddress: string }

/**
 * Removes an account's own pin. One release answers whether a row was deleted, so a contract another account or the
 * owner pinned is not found here, and one account cannot see or remove another's pin.
 *
 * @param input The release that deletes the pin for its owner, the account and the contract.
 * @returns `deleted`, or `not-found` when this account does not own the pin.
 */
export const deleteOwnedPin = async ({
  releasePin,
  key,
  walletAddress,
}: {
  releasePin: (key: OwnedContractKey) => Promise<boolean>
  key: ContractKey
  walletAddress: string
}): Promise<'deleted' | 'not-found'> => ((await releasePin({ ...key, walletAddress })) ? 'deleted' : 'not-found')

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

/** The most items and bytes one owned pin's contract may store. From the billing settings. */
export type SlotCaps = { itemCap: number; byteCap: number }

/** What a contract's slot already stores. */
export type SlotUsage = { itemsStored: number; bytesStored: number }

/**
 * Whether one more picture fits a slot: one more item, and its bytes, both under the caps.
 *
 * @param usage What the slot stores now, not counting the picture.
 * @param addBytes The picture's size in bytes.
 * @param caps The most items and bytes the slot may store.
 * @returns True when the picture may be stored.
 */
export const fitsWithinSlot = (usage: SlotUsage, addBytes: number, caps: SlotCaps): boolean =>
  usage.itemsStored + 1 <= caps.itemCap && usage.bytesStored + addBytes <= caps.byteCap

/**
 * The stored pictures a new pin takes over: most recently requested first, each one kept while both caps hold.
 * A picture that does not fit stays hot and is evicted by the ordinary rule.
 *
 * @param rows The hot pictures, most recently requested first.
 * @param caps The most items and bytes the slot may store.
 * @returns The pictures to promote to pinned, in the order given.
 */
export const chooseRowsWithinSlot = <Row extends { byteSize: number }>(rows: readonly Row[], caps: SlotCaps): Row[] => {
  const chosen: Row[] = []
  let usage: SlotUsage = { itemsStored: 0, bytesStored: 0 }
  for (const row of rows) {
    if (!fitsWithinSlot(usage, row.byteSize, caps)) continue
    chosen.push(row)
    usage = { itemsStored: usage.itemsStored + 1, bytesStored: usage.bytesStored + row.byteSize }
  }
  return chosen
}

/**
 * Remembers each contract's detected standard for `ttlMs`, so a preview and the pin that follows it, or repeated
 * previews, do not repeat the chain read. A failed read throws and is not remembered.
 * shortcut: an expired entry is replaced only when its contract is read again; add a sweep if previews reach many
 * contracts.
 *
 * @param options The clock, how long an answer lasts in milliseconds, and the chain read.
 * @returns A reader with the same answer as the chain read, served from memory while it is fresh.
 */
export const createStandardCache = ({
  now,
  ttlMs,
  read,
  maxEntries = MAX_REMEMBERED_ANSWERS,
}: {
  now: () => number
  ttlMs: number
  read: (key: ContractKey) => Promise<string | null>
  maxEntries?: number
}): ((key: ContractKey) => Promise<string | null>) => {
  const remembered = new Map<string, { standard: string | null; expiresAt: number }>()
  return async (key) => {
    const id = `${key.chainId}:${key.contract}`
    const known = remembered.get(id)
    if (known !== undefined && known.expiresAt > now()) return known.standard
    const standard = await read(key)
    remembered.delete(id)
    dropExpired(remembered, now())
    evictOldest(remembered, maxEntries)
    remembered.set(id, { standard, expiresAt: now() + ttlMs })
    return standard
  }
}

/** The most contracts one cache remembers. Past it the oldest answer goes first. */
export const MAX_REMEMBERED_ANSWERS = 1000

/** Removes every remembered answer whose time is up. */
const dropExpired = (remembered: Map<string, { expiresAt: number }>, moment: number): void => {
  for (const [id, answer] of remembered) if (answer.expiresAt <= moment) remembered.delete(id)
}

/** Removes the oldest answers until there is room for one more. Map keeps insertion order. */
const evictOldest = (remembered: Map<string, unknown>, maxEntries: number): void => {
  for (const oldest of remembered.keys()) {
    if (remembered.size < maxEntries) return
    remembered.delete(oldest)
  }
}
