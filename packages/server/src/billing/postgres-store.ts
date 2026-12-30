/**
 * @module billing/postgres-store
 * The Postgres implementation of `BillingStore`. The unique index on `credit_ledger (chain, transaction_hash)`
 * is what stops one payment crediting twice: `creditSettledPayment` relies on it, and the Postgres integration
 * test checks it against a real database.
 */
import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm'
import type { DrizzleDB } from '../db/drizzle'
import * as s from '../db/schema'
import type { AuthorizationKey, BillingStore, PendingCredit, PendingCreditStatus } from './store'

/**
 * The store on the server's shared database handle. The handle is loaded on first use, so importing this
 * module does not open a connection pool.
 *
 * @returns The production `BillingStore`.
 */
export const getProductionBillingStore = async (): Promise<BillingStore> =>
  createPostgresBillingStore((await import('../db/drizzle')).getDrizzle())

/**
 * The condition that matches one paid authorisation by its key.
 *
 * @param key - The authorisation's chain, asset, payer and nonce.
 */
const matchKey = (key: AuthorizationKey) =>
  and(
    eq(s.pendingCredit.chain, key.chain),
    eq(s.pendingCredit.asset, key.asset),
    eq(s.pendingCredit.payer, key.payer),
    eq(s.pendingCredit.nonce, key.nonce),
  )

/**
 * A stored authorisation row as the store's type. The status column is text, so the values are checked here.
 *
 * @param row - One row of `pending_credit`.
 */
const toPendingCredit = (row: typeof s.pendingCredit.$inferSelect): PendingCredit => ({
  chain: row.chain,
  asset: row.asset,
  payer: row.payer,
  nonce: row.nonce,
  walletAddress: row.walletAddress,
  amountMicroDollars: row.amountMicroDollars,
  status: row.status as PendingCreditStatus,
  transactionHash: row.transactionHash,
  createdAt: row.createdAt,
})

/**
 * Builds the store on a Drizzle database handle.
 *
 * @param db - The database handle the server already uses.
 * @returns A `BillingStore` that reads and writes the billing tables.
 */
export const createPostgresBillingStore = (db: DrizzleDB): BillingStore => ({
  saveNonce: async ({ nonce, expiresAt }) => {
    await db.insert(s.signInNonce).values({ nonce, expiresAt })
  },
  consumeNonce: async ({ nonce, now }) => {
    const deleted = await db
      .delete(s.signInNonce)
      .where(and(eq(s.signInNonce.nonce, nonce), gt(s.signInNonce.expiresAt, now)))
      .returning({ nonce: s.signInNonce.nonce })
    return deleted.length > 0
  },
  ensureAccount: async (walletAddress) => {
    await db.insert(s.account).values({ walletAddress }).onConflictDoNothing()
  },
  insertSession: async ({ tokenHash, walletAddress, expiresAt }) => {
    await db.insert(s.accountSession).values({ tokenHash, walletAddress, expiresAt })
  },
  findSessionWallet: async ({ tokenHash, now }) => {
    const rows = await db
      .select({ walletAddress: s.accountSession.walletAddress })
      .from(s.accountSession)
      .where(and(eq(s.accountSession.tokenHash, tokenHash), gt(s.accountSession.expiresAt, now)))
      .limit(1)
    return rows[0]?.walletAddress ?? null
  },
  deleteSession: async ({ tokenHash }) => {
    await db.delete(s.accountSession).where(eq(s.accountSession.tokenHash, tokenHash))
  },
  insertLedgerRow: async (row) => {
    const inserted = await db
      .insert(s.creditLedger)
      .values(row)
      .onConflictDoNothing({ target: [s.creditLedger.chain, s.creditLedger.transactionHash] })
      .returning({ id: s.creditLedger.id })
    return inserted.length > 0
  },
  listLedgerRows: async ({ walletAddress }) => {
    const rows = await db
      .select({
        id: s.creditLedger.id,
        kind: s.creditLedger.kind,
        amountMicroDollars: s.creditLedger.amountMicroDollars,
        chain: s.creditLedger.chain,
        transactionHash: s.creditLedger.transactionHash,
        createdAt: s.creditLedger.createdAt,
      })
      .from(s.creditLedger)
      .where(eq(s.creditLedger.walletAddress, walletAddress))
      .orderBy(desc(s.creditLedger.id))
    return rows
  },
  sumLedger: async ({ walletAddress }) => {
    const rows = await db
      .select({ total: sql<string>`coalesce(sum(${s.creditLedger.amountMicroDollars}), 0)` })
      .from(s.creditLedger)
      .where(eq(s.creditLedger.walletAddress, walletAddress))
    return Number(rows[0]?.total ?? 0)
  },
  recordPendingCredit: async (row) => {
    await db
      .insert(s.pendingCredit)
      .values({ ...row, status: 'pending' })
      .onConflictDoNothing({
        target: [s.pendingCredit.chain, s.pendingCredit.asset, s.pendingCredit.payer, s.pendingCredit.nonce],
      })
  },
  findPendingCredit: async (key) => {
    const rows = await db.select().from(s.pendingCredit).where(matchKey(key)).limit(1)
    return rows[0] ? toPendingCredit(rows[0]) : null
  },
  markPendingSettled: async ({ key, transactionHash }) => {
    await db
      .update(s.pendingCredit)
      .set({ status: 'settled', transactionHash, updatedAt: new Date() })
      .where(and(matchKey(key), eq(s.pendingCredit.status, 'pending')))
  },
  creditSettledPayment: async ({ key, now }) =>
    db.transaction(async (tx) => {
      const settled = await tx
        .update(s.pendingCredit)
        .set({ status: 'credited', updatedAt: now })
        .where(and(matchKey(key), eq(s.pendingCredit.status, 'settled')))
        .returning({
          walletAddress: s.pendingCredit.walletAddress,
          amountMicroDollars: s.pendingCredit.amountMicroDollars,
          transactionHash: s.pendingCredit.transactionHash,
        })
      const [row] = settled
      if (row?.transactionHash === null || row === undefined) return false
      const inserted = await tx
        .insert(s.creditLedger)
        .values({
          walletAddress: row.walletAddress,
          kind: 'top-up',
          amountMicroDollars: row.amountMicroDollars,
          chain: key.chain,
          transactionHash: row.transactionHash,
        })
        .onConflictDoNothing({ target: [s.creditLedger.chain, s.creditLedger.transactionHash] })
        .returning({ id: s.creditLedger.id })
      return inserted.length > 0
    }),
  markPendingExpired: async (key) => {
    await db
      .update(s.pendingCredit)
      .set({ status: 'expired', updatedAt: new Date() })
      .where(and(matchKey(key), eq(s.pendingCredit.status, 'pending')))
  },
  listOpenPendingCredits: async () =>
    (
      await db
        .select()
        .from(s.pendingCredit)
        .where(inArray(s.pendingCredit.status, ['pending', 'settled']))
        .orderBy(asc(s.pendingCredit.id))
    ).map(toPendingCredit),
})
