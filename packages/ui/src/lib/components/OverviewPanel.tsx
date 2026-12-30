import type { ReactNode } from 'react'
import { useCountUp } from '../hooks/useCountUp'
import { daysRemaining, daysSinceFirstActivity, formatCost, formatDollars } from '../utils/account'
import { formatDayCount, isLowBalance, LOW_BALANCE_DAYS } from '../utils/pins'
import type { UsageDay } from '../account/pins-api'
import SpendChart from './SpendChart'

/** The fewest days with activity before the balance chart is drawn. Fewer days say nothing a chart can show. */
export const CHART_MIN_DAYS = 3

/**
 * The overview's state: loading, failed, or the figures, the top-up section and the usage once they are read.
 * `topUp` is the add-credit section, placed under the figures so a new account finds it first.
 */
export type OverviewPanelProps =
  | { status: 'loading' }
  | { status: 'error' }
  | {
      status: 'ready'
      balanceMicroDollars: number
      dailyCostMicroDollars: number
      usageDays: readonly UsageDay[]
      topUp?: ReactNode
    }

/** A label above one figure. The label and the figure never wrap. */
function Figure({ label, children }: { label: string; children: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-sm text-content-muted">{label}</dt>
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
 * The balance chart once the account has enough days of activity to draw one. Before that, one plain sentence.
 *
 * @param props.days - The usage rows, oldest first, including the days before the first activity.
 */
function History({ days }: { days: readonly UsageDay[] }) {
  const activeDays = daysSinceFirstActivity(days)
  if (activeDays.length < CHART_MIN_DAYS)
    return (
      <p className="text-sm text-content-muted">The balance chart appears after {CHART_MIN_DAYS} days of activity.</p>
    )
  return <SpendChart days={activeDays} />
}

/**
 * The account summary: the balance, how long it lasts at the daily cost of the pinned contracts, the top-up section,
 * and the balance chart once there is history to chart. Under `LOW_BALANCE_DAYS` the panel says so in the warning
 * colour, as text.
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
      className="flex flex-col gap-6 rounded-2xl bg-surface-raised p-6 md:p-8">
      <h2 id="overview-heading" className="sr-only">
        Overview
      </h2>
      <div className="flex flex-col gap-1">
        <span className="text-sm text-content-muted">Your balance</span>
        <span className="font-heading text-5xl font-semibold tabular-nums tracking-tight text-content-strong md:text-6xl">
          <CountingBalance microDollars={props.balanceMicroDollars} />
        </span>
        {props.balanceMicroDollars === 0 && (
          <p className="text-content-muted">Add credit below, then pin a contract to store its item images.</p>
        )}
      </div>
      <dl className="grid grid-cols-2 gap-x-8 gap-y-4 py-2 sm:max-w-lg">
        <Figure label="Days left at this rate">{wholeDays === null ? 'No pins yet' : formatDayCount(wholeDays)}</Figure>
        <Figure label="Daily cost of pins">{`${formatCost(props.dailyCostMicroDollars)} a day`}</Figure>
      </dl>
      {low && (
        <p role="status" className="rounded-md border border-warning-edge bg-warning-soft px-4 py-3 text-warning">
          Under {LOW_BALANCE_DAYS} days left. Top up now so your pinned contracts keep their images stored.
        </p>
      )}
      {props.topUp}
      <History days={props.usageDays} />
    </section>
  )
}
