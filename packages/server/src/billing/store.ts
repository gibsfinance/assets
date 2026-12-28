/**
 * @module billing/store
 * What the billing code asks of storage. The sign-in and ledger logic depend only on this type, so their
 * tests run against an in-memory store. `postgres-store.ts` is the production implementation.
 */

/** One row of the credit ledger, as the account page reads it. */
export type LedgerRow = {
  id: number
  kind: string
  amountMicroDollars: number
  chain: string | null
  transactionHash: string | null
  createdAt: Date
}

/** What a caller writes to the ledger. Only top-ups carry a chain and transaction hash. */
export type LedgerInsert = {
  walletAddress: string
  kind: string
  amountMicroDollars: number
  chain: string | null
  transactionHash: string | null
}

/** The payment authorisation a top-up is paid with. The chain and asset name the token; the nonce is one use. */
export type AuthorizationKey = {
  chain: string
  asset: string
  payer: string
  nonce: string
}

/** Where a paid authorisation stands. See `pending_credit` in the schema. */
export type PendingCreditStatus = 'pending' | 'settled' | 'credited' | 'expired'

/** A paid authorisation, as storage keeps it. */
export type PendingCredit = AuthorizationKey & {
  walletAddress: string
  amountMicroDollars: number
  status: PendingCreditStatus
  transactionHash: string | null
  createdAt: Date
}

/** What a caller records before settlement. */
export type PendingCreditInsert = AuthorizationKey & {
  walletAddress: string
  amountMicroDollars: number
}

/** The storage operations for sign-in, sessions, the credit ledger and paid authorisations. */
export type BillingStore = {
  /** Keeps a one-time sign-in nonce until it is consumed or expires. */
  saveNonce: (input: { nonce: string; expiresAt: Date }) => Promise<void>
  /** Deletes the nonce if it exists and has not expired. True only for the one caller that deleted it. */
  consumeNonce: (input: { nonce: string; now: Date }) => Promise<boolean>
  /** Creates the account for a wallet address if it does not exist yet. */
  ensureAccount: (walletAddress: string) => Promise<void>
  /** Stores a session by the hash of its token. */
  insertSession: (input: { tokenHash: string; walletAddress: string; expiresAt: Date }) => Promise<void>
  /** The wallet address of an unexpired session, or null. */
  findSessionWallet: (input: { tokenHash: string; now: Date }) => Promise<string | null>
  /** Deletes one session by the hash of its token. */
  deleteSession: (input: { tokenHash: string }) => Promise<void>
  /** Appends a ledger row. False when a row with the same chain and transaction hash already exists. */
  insertLedgerRow: (row: LedgerInsert) => Promise<boolean>
  /** The ledger rows of one account, newest first. */
  listLedgerRows: (input: { walletAddress: string }) => Promise<LedgerRow[]>
  /** The sum of one account's ledger, in micro-dollars. */
  sumLedger: (input: { walletAddress: string }) => Promise<number>
  /** Records a verified authorisation as `pending`, before settlement. A repeat of the same key changes nothing. */
  recordPendingCredit: (row: PendingCreditInsert) => Promise<void>
  /** The stored authorisation for a key, or null. */
  findPendingCredit: (key: AuthorizationKey) => Promise<PendingCredit | null>
  /** Moves a `pending` authorisation to `settled` and keeps its transaction hash. Other states are unchanged. */
  markPendingSettled: (input: { key: AuthorizationKey; transactionHash: string }) => Promise<void>
  /**
   * Writes the ledger row and marks the authorisation `credited`, in one transaction. Only a `settled`
   * authorisation is credited. False when the ledger already had the payment's row.
   */
  creditSettledPayment: (input: { key: AuthorizationKey; now: Date }) => Promise<boolean>
  /** Moves a `pending` authorisation to `expired`: the chain never used it. */
  markPendingExpired: (key: AuthorizationKey) => Promise<void>
  /** Authorisations not yet credited or expired, oldest first. */
  listOpenPendingCredits: () => Promise<PendingCredit[]>
}
