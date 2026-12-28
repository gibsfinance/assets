import { useCountUp } from '../hooks/useCountUp'
import { daysRemaining, formatCost, formatDollars } from '../utils/account'
import { formatDayCount, isLowBalance, LOW_BALANCE_DAYS } from '../utils/pins'
import type { UsageDay } from '../account/pins-api'
import SpendChart from './SpendChart'

/** The overview's state: loading, failed, or the figures and 30 days of usage once they are read. */
export type OverviewPanelProps =
  | { status: 'loading' }
  | { status: 'error' }
  | {
      status: 'ready'
      balanceMicroDollars: number
      dailyCostMicroDollars: number
      usageDays: readonly UsageDay[]
    }

/** A label above one figure. The label and the figure never wrap. */
function Figure({ label, children }: { label: string; children: string }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="whitespace-nowrap text-sm text-content-muted">{label}</dt>
      <dd className="whitespace-nowrap font-heading text-2xl font-semibold tabular-nums text-content-strong">
        {children}
      </dd>
    </div>
  )
}

/** The balance, counting from its last value to a new one when a top-up or a charge changes it. */
function CountingBalance({ microDollars }: { microDollars: number }) {
  return <>{formatDollars(useCountUp(microDollars))}</>
}

/**
 * The hero of the account: the balance, how long it lasts at the daily cost of the pinned contracts, and the
 * balance and spend over the last 30 days. Under `LOW_BALANCE_DAYS` the panel says so in the warning colour, as text.
 *
 * @param props - The overview's state.
 */
export default function OverviewPanel(props: OverviewPanelProps) {
  if (props.status === 'loading') return <p className="text-content-subtle">Loading your balance…</p>
  if (props.status === 'error')
    return (
      <p role="alert" className="text-danger-strong">
        Your balance could not be loaded. Reload the page to try again.
      </p>
    )
  const days = daysRemaining(props.balanceMicroDollars, props.dailyCostMicroDollars)
  const wholeDays = days === null ? null : Math.floor(days)
  const low = isLowBalance(days)
  return (
    <section
      aria-labelledby="overview-heading"
      className="flex flex-col gap-8 rounded-2xl border border-border-subtle bg-surface-raised p-6 md:p-8">
      <h2 id="overview-heading" className="sr-only">
        Overview
      </h2>
      <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-6">
        <div className="flex flex-col gap-1">
          <span className="whitespace-nowrap text-sm text-content-muted">Balance</span>
          <span className="font-heading text-5xl font-semibold tabular-nums tracking-tight text-content-strong md:text-6xl">
            <CountingBalance microDollars={props.balanceMicroDollars} />
          </span>
        </div>
        <dl className="flex flex-wrap gap-x-10 gap-y-4">
          <Figure label="Days left at this rate">
            {wholeDays === null ? 'No pins yet' : formatDayCount(wholeDays)}
          </Figure>
          <Figure label="Daily cost of pins">{`${formatCost(props.dailyCostMicroDollars)} a day`}</Figure>
        </dl>
      </div>
      {low && (
        <p role="status" className="rounded-md border border-warning-edge bg-warning-soft px-4 py-3 text-warning">
          Under {LOW_BALANCE_DAYS} days left. Top up now so your pinned contracts keep their images stored.
        </p>
      )}
      <SpendChart days={props.usageDays} />
    </section>
  )
}
