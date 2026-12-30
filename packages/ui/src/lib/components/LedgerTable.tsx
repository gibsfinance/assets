import type { LedgerRow } from '../account/account-api'
import { formatDollars } from '../utils/account'
import { chainIdFromCaip } from '../utils/ledger'
import { transactionExplorerUrl } from '../utils/pins'

/** The ledger's state: loading, failed, or the rows once they are read. */
export type LedgerTableProps =
  { status: 'loading' } | { status: 'error' } | { status: 'ready'; rows: readonly LedgerRow[] }

/** The words for each kind of row. An unknown kind shows as the server sent it. */
const KIND_LABELS: Readonly<Record<string, string>> = { 'top-up': 'Top-up', charge: 'Charge' }

/**
 * @param hash - A transaction hash.
 * @returns The first ten and last six characters, so the hash fits on a phone.
 */
const shortHash = (hash: string): string => `${hash.slice(0, 10)}…${hash.slice(-6)}`

/**
 * @param row - The ledger row.
 * @returns The kind and the time, such as `Top-up, Dec 28, 3:41 PM`.
 */
const ledgerLabel = (row: LedgerRow): string => {
  const when = new Date(row.createdAt).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
  return `${KIND_LABELS[row.kind] ?? row.kind}, ${when}`
}

/**
 * One activity line: a muted label on the left and the amount on the right. A transaction hash links to its explorer.
 *
 * @param props.row - The row to show.
 */
function LedgerEntry({ row }: { row: LedgerRow }) {
  const chainId = chainIdFromCaip(row.chain)
  const explorer =
    chainId === null || row.transactionHash === null ? null : transactionExplorerUrl(chainId, row.transactionHash)
  return (
    <li className="flex items-baseline justify-between gap-4 py-1.5 text-sm text-content-muted">
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-3">
        <span>{ledgerLabel(row)}</span>
        {explorer !== null && row.transactionHash !== null && (
          <a
            href={explorer}
            target="_blank"
            rel="noopener noreferrer"
            title={row.transactionHash}
            className="whitespace-nowrap font-mono text-xs text-content-control underline-offset-4 hover:underline">
            {shortHash(row.transactionHash)}
          </a>
        )}
      </span>
      <span className="whitespace-nowrap tabular-nums">{formatDollars(row.amountMicroDollars)}</span>
    </li>
  )
}

/**
 * Shows credit activity, newest first, as plain muted lines. Rows are only ever added, so the list never edits a row.
 *
 * @param props - The table's state.
 */
export default function LedgerTable(props: LedgerTableProps) {
  if (props.status === 'loading') return <p className="text-content-subtle">Loading the ledger…</p>
  if (props.status === 'error')
    return (
      <p role="alert" className="text-danger-strong">
        The ledger could not be loaded.
      </p>
    )
  if (props.rows.length === 0) return <p className="text-content-subtle">No credit has been added or spent yet.</p>
  return (
    <ul className="flex flex-col">
      {props.rows.map((row, index) => (
        <LedgerEntry key={`${row.createdAt}-${index}`} row={row} />
      ))}
    </ul>
  )
}
