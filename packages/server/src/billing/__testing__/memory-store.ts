/**
 * An in-memory `BillingStore` for tests. It follows the same rules as the Postgres store: a nonce is
 * consumed by one caller only, and a ledger row with a chain and transaction hash that already exists is
 * refused. The Postgres store relies on a unique index for that rule, so a test here shows the rule, and
 * the integration test shows the index enforces it.
 */
import type { AuthorizationKey, BillingStore, LedgerRow, PendingCredit } from '../store'

/** A ledger row with the wallet it belongs to, as the in-memory store keeps it. */
export type StoredLedgerRow = LedgerRow & { walletAddress: string }

const sameKey = (first: AuthorizationKey, second: AuthorizationKey): boolean =>
  first.chain === second.chain &&
  first.asset === second.asset &&
  first.payer === second.payer &&
  first.nonce === second.nonce

/**
 * Creates an empty in-memory store. Its maps are exposed so a test can look at what was stored.
 *
 * @returns The store, with its nonces, sessions, accounts, ledger and paid authorisations.
 */
export const createMemoryBillingStore = () => {
  const nonces = new Map<string, Date>()
  const sessions = new Map<string, { walletAddress: string; expiresAt: Date }>()
  const accounts = new Set<string>()
  const ledger: StoredLedgerRow[] = []
  const pendingCredits: PendingCredit[] = []
  let nextLedgerId = 1

  /** Appends a ledger row, or refuses one that repeats a chain and transaction hash. */
  const appendLedgerRow = (row: {
    walletAddress: string
    kind: string
    amountMicroDollars: number
    chain: string | null
    transactionHash: string | null
  }): boolean => {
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
  }

  /** Changes the state of the authorisation with `key`, when it is in one of the `from` states. */
  const transition = (key: AuthorizationKey, from: PendingCredit['status'][], change: Partial<PendingCredit>): void => {
    for (const stored of pendingCredits) {
      if (sameKey(stored, key) && from.includes(stored.status)) Object.assign(stored, change)
    }
  }

  const store: BillingStore & {
    nonces: Map<string, Date>
    sessions: Map<string, { walletAddress: string; expiresAt: Date }>
    accounts: Set<string>
    ledger: StoredLedgerRow[]
    pendingCredits: PendingCredit[]
  } = {
    nonces,
    sessions,
    accounts,
    ledger,
    pendingCredits,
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
    insertLedgerRow: async (row) => appendLedgerRow(row),
    listLedgerRows: async ({ walletAddress }) =>
      ledger.filter((row) => row.walletAddress === walletAddress).sort((first, second) => second.id - first.id),
    sumLedger: async ({ walletAddress }) =>
      ledger
        .filter((row) => row.walletAddress === walletAddress)
        .reduce((total, row) => total + row.amountMicroDollars, 0),
    recordPendingCredit: async (row) => {
      if (pendingCredits.some((stored) => sameKey(stored, row))) return
      pendingCredits.push({ ...row, status: 'pending', transactionHash: null, createdAt: new Date(0) })
    },
    findPendingCredit: async (key) => {
      const found = pendingCredits.find((stored) => sameKey(stored, key))
      return found === undefined ? null : { ...found }
    },
    markPendingSettled: async ({ key, transactionHash }) => {
      transition(key, ['pending'], { status: 'settled', transactionHash })
    },
    creditSettledPayment: async ({ key }) => {
      const row = pendingCredits.find((stored) => sameKey(stored, key) && stored.status === 'settled')
      if (row?.transactionHash === null || row === undefined) return false
      transition(key, ['settled'], { status: 'credited' })
      return appendLedgerRow({
        walletAddress: row.walletAddress,
        kind: 'top-up',
        amountMicroDollars: row.amountMicroDollars,
        chain: key.chain,
        transactionHash: row.transactionHash,
      })
    },
    markPendingExpired: async (key) => {
      transition(key, ['pending'], { status: 'expired' })
    },
    listOpenPendingCredits: async () =>
      pendingCredits
        .filter((stored) => stored.status === 'pending' || stored.status === 'settled')
        .map((stored) => ({ ...stored })),
  }
  return store
}
