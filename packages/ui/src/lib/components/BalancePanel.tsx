import type { ReactNode } from 'react'
import { daysRemaining, formatDollars } from '../utils/account'

/** The balance panel's state: loading, failed, or the figures once they are read. */
export type BalancePanelProps =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; balanceMicroDollars: number; spentLastDayMicroDollars: number }

/** One labelled figure in the panel. */
function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-sm text-content-subtle">{label}</dt>
      <dd className="text-2xl font-semibold text-content-strong">{children}</dd>
    </div>
  )
}

/**
 * Shows the balance, the spend of the last 24 hours, and how many days the balance lasts at that spend.
 *
 * @param props - The panel's state.
 */
export default function BalancePanel(props: BalancePanelProps) {
  if (props.status === 'loading') return <p className="text-content-subtle">Loading your balance…</p>
  if (props.status === 'error')
    return (
      <p role="alert" className="text-danger-strong">
        Your balance could not be loaded.
      </p>
    )
  const days = daysRemaining(props.balanceMicroDollars, props.spentLastDayMicroDollars)
  return (
    <dl className="grid grid-cols-2 gap-6">
      <Figure label="Balance">{formatDollars(props.balanceMicroDollars)}</Figure>
      <Figure label="Spent in the last 24 hours">{formatDollars(props.spentLastDayMicroDollars)}</Figure>
      <div className="col-span-2">
        <dt className="text-sm text-content-subtle">Days left at that rate</dt>
        <dd className="text-2xl font-semibold text-content-strong">
          {days === null ? 'no pinned contracts yet' : formatDays(Math.floor(days))}
        </dd>
      </div>
    </dl>
  )
}

/**
 * @param count - Whole days.
 * @returns `1 day` or `N days`.
 */
const formatDays = (count: number): string => (count === 1 ? '1 day' : `${count} days`)
