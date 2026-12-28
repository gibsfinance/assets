import type { LedgerRow } from '../account/account-api'
import { formatDollars } from '../utils/account'

/** The ledger table's state: loading, failed, or the rows once they are read. */
export type LedgerTableProps =
  { status: 'loading' } | { status: 'error' } | { status: 'ready'; rows: readonly LedgerRow[] }

/**
 * Shows the credit ledger, newest first. Rows are only ever added, so the table never edits a row.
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
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-content-subtle">
          <tr>
            <th className="py-2 pr-4 font-medium">When</th>
            <th className="py-2 pr-4 font-medium">Kind</th>
            <th className="py-2 pr-4 text-right font-medium">Amount</th>
            <th className="py-2 pr-4 font-medium">Chain</th>
            <th className="py-2 font-medium">Transaction</th>
          </tr>
        </thead>
        <tbody className="text-content-body">
          {props.rows.map((row, index) => (
            <tr key={`${row.createdAt}-${index}`} className="border-t border-border-subtle">
              <td className="py-2 pr-4">{new Date(row.createdAt).toLocaleString()}</td>
              <td className="py-2 pr-4">{row.kind}</td>
              <td className="py-2 pr-4 text-right tabular-nums">{formatDollars(row.amountMicroDollars)}</td>
              <td className="py-2 pr-4">{row.chain ?? '—'}</td>
              <td className="break-all py-2 font-mono text-xs">{row.transactionHash ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
