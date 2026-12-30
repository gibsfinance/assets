/**
 * @module billing/pending-credit
 * Keeps a paid top-up from being charged and not credited.
 *
 * The route writes the paid authorisation as `pending` before it settles, then stores the transaction hash as
 * `settled`, then credits it in one transaction with the ledger row. A failure at any step leaves a row that
 * names the payer, the authorisation and the amount, so nothing paid is lost. A resend of a settled payment
 * completes the credit without settling again. The admin command settles the open rows: it credits a settled
 * row, and expires a pending row whose authorisation the chain never used.
 */
import type { AuthorizationKey, BillingStore, PendingCredit, PendingCreditInsert } from './store'

/** How many times a write is tried, and how long to wait between tries. */
export type CreditRetryOptions = { attempts: number; retryDelayMs: number }

/** Three tries, 200 ms apart. A database that is down for longer than about half a second is not retried away. */
export const DEFAULT_CREDIT_RETRY: CreditRetryOptions = { attempts: 3, retryDelayMs: 200 }

/** What became of a settled payment's credit. `unwritten` means every attempt failed. */
export type CreditOutcome = 'credited' | 'already-credited' | 'unwritten'

const delay = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds))

/**
 * Runs a write until it succeeds or the attempts run out.
 *
 * @param operation - The write to try.
 * @param options - How many attempts, and the wait between them.
 * @returns True when a try succeeded, false when every try threw.
 */
const writeWithRetries = async (operation: () => Promise<unknown>, options: CreditRetryOptions): Promise<boolean> => {
  for (let attempt = 1; attempt <= options.attempts; attempt++) {
    try {
      await operation()
      return true
    } catch (error) {
      console.error(`billing: write failed (attempt ${attempt} of ${options.attempts})`, error)
    }
    if (attempt < options.attempts) await delay(options.retryDelayMs)
  }
  return false
}

/**
 * Lowercases an authorisation key's addresses and nonce, so one payment has one key whatever case it arrived in.
 *
 * @param key - The key as the payment named it.
 */
export const normalizeKey = (key: AuthorizationKey): AuthorizationKey => ({
  chain: key.chain,
  asset: key.asset.toLowerCase(),
  payer: key.payer.toLowerCase(),
  nonce: key.nonce.toLowerCase(),
})

/**
 * Records a verified authorisation as `pending`, before the route settles it.
 *
 * @param input.store - The billing storage.
 * @param input.row - The authorisation, its wallet and its amount.
 * @param input.retry - Retry settings; the default is `DEFAULT_CREDIT_RETRY`.
 * @returns False when every try failed. Nothing has been settled at that point, so nothing was charged.
 */
export const recordAuthorization = (input: {
  store: BillingStore
  row: PendingCreditInsert
  retry?: CreditRetryOptions
}): Promise<boolean> =>
  writeWithRetries(() => input.store.recordPendingCredit(input.row), input.retry ?? DEFAULT_CREDIT_RETRY)

/**
 * Stores the transaction hash of a settled authorisation.
 *
 * @param input.store - The billing storage.
 * @param input.key - The authorisation that settled.
 * @param input.transactionHash - The hash the facilitator returned.
 * @param input.retry - Retry settings; the default is `DEFAULT_CREDIT_RETRY`.
 * @returns False when every try failed. The payment is then settled but not marked, and the admin command reports it.
 */
export const recordSettlement = (input: {
  store: BillingStore
  key: AuthorizationKey
  transactionHash: string
  retry?: CreditRetryOptions
}): Promise<boolean> =>
  writeWithRetries(
    () => input.store.markPendingSettled({ key: input.key, transactionHash: input.transactionHash }),
    input.retry ?? DEFAULT_CREDIT_RETRY,
  )

/**
 * Writes the ledger row for a settled authorisation and marks it credited, in one transaction.
 *
 * @param input.store - The billing storage.
 * @param input.key - The settled authorisation.
 * @param input.now - The time recorded on the authorisation.
 * @param input.retry - Retry settings; the default is `DEFAULT_CREDIT_RETRY`.
 * @returns `credited`, `already-credited` when the ledger already had the payment, or `unwritten` after every try failed.
 */
export const creditSettledPayment = async (input: {
  store: BillingStore
  key: AuthorizationKey
  now: Date
  retry?: CreditRetryOptions
}): Promise<CreditOutcome> => {
  let inserted = false
  const written = await writeWithRetries(async () => {
    inserted = await input.store.creditSettledPayment({ key: input.key, now: input.now })
  }, input.retry ?? DEFAULT_CREDIT_RETRY)
  if (!written) return 'unwritten'
  return inserted ? 'credited' : 'already-credited'
}

/** What the admin command did with one open authorisation. */
export type ResolvedPendingCredit = {
  credit: PendingCredit
  outcome: 'credited' | 'already-credited' | 'expired' | 'held'
}

/**
 * Settles every open authorisation. A `settled` row is credited. A `pending` row is expired when the chain never
 * used its authorisation; when the chain did use it, the transaction hash was lost, so the row is held for a
 * person to check. Running it again changes nothing: a credited or expired row is no longer open.
 *
 * @param input.store - The billing storage.
 * @param input.now - The time recorded on each credited row.
 * @param input.authorizationUsed - Asks the token contract whether an authorisation was used.
 * @returns One entry per open authorisation, in the order they were recorded.
 */
export const resolvePendingCredits = async (input: {
  store: BillingStore
  now: Date
  authorizationUsed: (key: AuthorizationKey) => Promise<boolean>
}): Promise<ResolvedPendingCredit[]> => {
  const open = await input.store.listOpenPendingCredits()
  const resolved: ResolvedPendingCredit[] = []
  for (const credit of open) {
    const outcome = await resolveOne({ ...input, credit })
    resolved.push({ credit, outcome })
  }
  return resolved
}

/**
 * Resolves one open authorisation.
 *
 * @param input.store - The billing storage.
 * @param input.credit - The open authorisation.
 * @param input.now - The time recorded on a credited row.
 * @param input.authorizationUsed - Asks the token contract whether an authorisation was used.
 */
const resolveOne = async (input: {
  store: BillingStore
  credit: PendingCredit
  now: Date
  authorizationUsed: (key: AuthorizationKey) => Promise<boolean>
}): Promise<ResolvedPendingCredit['outcome']> => {
  if (input.credit.status === 'settled') {
    const outcome = await creditSettledPayment({
      store: input.store,
      key: input.credit,
      now: input.now,
      retry: { attempts: 1, retryDelayMs: 0 },
    })
    return outcome === 'unwritten' ? 'held' : outcome
  }
  const used = await input.authorizationUsed(input.credit)
  if (used) return 'held'
  await input.store.markPendingExpired(input.credit)
  return 'expired'
}
