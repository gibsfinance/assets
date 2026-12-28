/**
 * An in-memory `BillingStore` for tests. It follows the same rules as the Postgres store: a nonce is
 * consumed by one caller only, and a ledger row with a chain and transaction hash that already exists is
 * refused. The Postgres store relies on a unique index for that rule, so a test here shows the rule, and
 * the integration test shows the index enforces it.
 */
import type { BillingStore, LedgerRow } from '../store'

/** A ledger row with the wallet it belongs to, as the in-memory store keeps it. */
export type StoredLedgerRow = LedgerRow & { walletAddress: string }

/**
 * Creates an empty in-memory store. Its maps are exposed so a test can look at what was stored.
 *
 * @returns The store, with its nonces, sessions, accounts and ledger.
 */
export const createMemoryBillingStore = () => {
  const nonces = new Map<string, Date>()
  const sessions = new Map<string, { walletAddress: string; expiresAt: Date }>()
  const accounts = new Set<string>()
  const ledger: StoredLedgerRow[] = []
  let nextLedgerId = 1

  const store: BillingStore & {
    nonces: Map<string, Date>
    sessions: Map<string, { walletAddress: string; expiresAt: Date }>
    accounts: Set<string>
    ledger: StoredLedgerRow[]
  } = {
    nonces,
    sessions,
    accounts,
    ledger,
    saveNonce: async ({ nonce, expiresAt }) => {
      nonces.set(nonce, expiresAt)
    },
    consumeNonce: async ({ nonce, now }) => {
      const expiresAt = nonces.get(nonce)
      if (expiresAt === undefined || expiresAt <= now) return false
      nonces.delete(nonce)
      return true
    },
    ensureAccount: async (walletAddress) => {
      accounts.add(walletAddress)
    },
    insertSession: async ({ tokenHash, walletAddress, expiresAt }) => {
      sessions.set(tokenHash, { walletAddress, expiresAt })
    },
    findSessionWallet: async ({ tokenHash, now }) => {
      const session = sessions.get(tokenHash)
      if (session === undefined || session.expiresAt <= now) return null
      return session.walletAddress
    },
    deleteSession: async ({ tokenHash }) => {
      sessions.delete(tokenHash)
    },
    insertLedgerRow: async (row) => {
      const duplicate =
        row.chain !== null &&
        row.transactionHash !== null &&
        ledger.some((stored) => stored.chain === row.chain && stored.transactionHash === row.transactionHash)
      if (duplicate) return false
      ledger.push({
        id: nextLedgerId++,
        walletAddress: row.walletAddress,
        kind: row.kind,
        amountMicroDollars: row.amountMicroDollars,
        chain: row.chain,
        transactionHash: row.transactionHash,
        createdAt: new Date(0),
      })
      return true
    },
    listLedgerRows: async ({ walletAddress }) =>
      ledger.filter((row) => row.walletAddress === walletAddress).sort((first, second) => second.id - first.id),
    sumLedger: async ({ walletAddress }) =>
      ledger
        .filter((row) => row.walletAddress === walletAddress)
        .reduce((total, row) => total + row.amountMicroDollars, 0),
  }
  return store
}
