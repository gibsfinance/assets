import type { LedgerRow } from '../account/account-api'
import { formatDollars } from '../utils/account'
import { chainIdFromCaip, formatLedgerDay, groupLedgerByDay } from '../utils/ledger'
import { pinChainName, transactionExplorerUrl } from '../utils/pins'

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
 * One ledger row. It wraps into a card on a phone and reads as one line on a wide screen.
 *
 * @param props.row - The row to show.
 */
function LedgerEntry({ row }: { row: LedgerRow }) {
  const chainId = chainIdFromCaip(row.chain)
  const explorer =
    chainId === null || row.transactionHash === null ? null : transactionExplorerUrl(chainId, row.transactionHash)
  return (
    <li className="flex flex-wrap items-baseline gap-x-6 gap-y-1 py-3">
      <span className="whitespace-nowrap text-sm tabular-nums text-content-muted">
        {new Date(row.createdAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
      </span>
      <span className="whitespace-nowrap text-content-body">{KIND_LABELS[row.kind] ?? row.kind}</span>
      <span className="whitespace-nowrap text-sm text-content-muted">
        {chainId === null ? '' : pinChainName(chainId)}
      </span>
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
      <span className="ml-auto whitespace-nowrap text-right tabular-nums text-content-strong">
        {formatDollars(row.amountMicroDollars)}
      </span>
    </li>
  )
}

/**
 * Shows the credit ledger, grouped by day, newest first. Rows are only ever added, so the list never edits a row.
 * Each day's heading carries that day's net amount.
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
    <div className="flex flex-col gap-6">
      {groupLedgerByDay(props.rows).map((group) => (
        <section key={group.day} aria-label={formatLedgerDay(group.day)} className="flex flex-col">
          <div className="flex items-baseline justify-between gap-4 border-b border-border-subtle pb-2">
            <h3 className="whitespace-nowrap text-sm font-medium text-content-muted">{formatLedgerDay(group.day)}</h3>
            <span className="whitespace-nowrap text-sm tabular-nums text-content-muted">
              Net {formatDollars(group.rows.reduce((total, row) => total + row.amountMicroDollars, 0))}
            </span>
          </div>
          <ul className="divide-y divide-border-subtle">
            {group.rows.map((row, index) => (
              <LedgerEntry key={`${row.createdAt}-${index}`} row={row} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
