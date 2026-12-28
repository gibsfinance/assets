/**
 * @module billing/postgres-store
 * The Postgres implementation of `BillingStore`. The unique index on `credit_ledger (chain, transaction_hash)`
 * is what stops one payment crediting twice: `insertLedgerRow` relies on it, and the Postgres integration
 * test checks it against a real database.
 */
import { and, desc, eq, gt, sql } from 'drizzle-orm'
import type { DrizzleDB } from '../db/drizzle'
import * as s from '../db/schema'
import type { BillingStore } from './store'

/**
 * The store on the server's shared database handle. The handle is loaded on first use, so importing this
 * module does not open a connection pool.
 *
 * @returns The production `BillingStore`.
 */
export const getProductionBillingStore = async (): Promise<BillingStore> =>
  createPostgresBillingStore((await import('../db/drizzle')).getDrizzle())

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
})
