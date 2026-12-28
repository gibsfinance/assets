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

/** The storage operations for sign-in, sessions and the credit ledger. */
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
}
