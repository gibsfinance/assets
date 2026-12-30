import type { ReactNode } from 'react'
import { useCountUp } from '../hooks/useCountUp'
import { daysRemaining, daysSinceFirstActivity, formatCost, formatDollars } from '../utils/account'
import { formatDayCount, isLowBalance, LOW_BALANCE_DAYS } from '../utils/pins'
import type { UsageDay } from '../account/pins-api'
import SpendChart from './SpendChart'

/** The fewest days with activity before the balance chart is drawn. Fewer days say nothing a chart can show. */
export const CHART_MIN_DAYS = 3

/**
 * The credit overview's state: loading, failed, or the figures once they are read. `action` is the top-up button,
 * placed beside the balance. `topUp` is the top-up form, placed under the chart.
 */
export type OverviewPanelProps =
  | { status: 'loading' }
  | { status: 'error' }
  | {
      status: 'ready'
      balanceMicroDollars: number
      dailyCostMicroDollars: number
      usageDays: readonly UsageDay[]
      action?: ReactNode
      topUp?: ReactNode
    }

/** The balance, counting from its last value to a new one when a top-up or a charge changes it. */
function CountingBalance({ microDollars }: { microDollars: number }) {
  return <>{formatDollars(useCountUp(microDollars))}</>
}

/**
 * The balance chart once the account has enough days of activity to draw one. Before that, nothing is drawn.
 *
 * @param props.days - The usage rows, oldest first, including the days before the first activity.
 */
function History({ days }: { days: readonly UsageDay[] }) {
  const activeDays = daysSinceFirstActivity(days)
  if (activeDays.length < CHART_MIN_DAYS) return null
  return <SpendChart days={activeDays} />
}

/**
 * The line under the balance: the daily cost and how long the balance lasts, or "No pins yet" before any pin.
 *
 * @param dailyCostMicroDollars - The cost of all pins in one day, in micro-dollars.
 * @param wholeDays - Whole days the balance lasts, or null when nothing is pinned.
 * @returns The sentence to show.
 */
const creditLine = (dailyCostMicroDollars: number, wholeDays: number | null): string =>
  wholeDays === null
    ? 'No pins yet'
    : `${formatCost(dailyCostMicroDollars)} a day · lasts about ${formatDayCount(wholeDays)}`

/**
 * The credit summary: a small label, the balance in large type, one muted line about the daily cost, and the top-up
 * button beside the balance. The chart sits under the line once there is history to chart, and the top-up form, when
 * open, sits last. Under `LOW_BALANCE_DAYS` the summary says so in the warning colour, as text.
 *
 * @param props - The overview's state.
 */
export default function OverviewPanel(props: OverviewPanelProps) {
  if (props.status === 'loading') return <p className="text-content-subtle">Loading your credit…</p>
  if (props.status === 'error')
    return (
      <p role="alert" className="text-danger-strong">
        Your credit could not be loaded. Reload the page to try again.
      </p>
    )
  const days = daysRemaining(props.balanceMicroDollars, props.dailyCostMicroDollars)
  const wholeDays = days === null ? null : Math.floor(days)
  return (
    <section aria-labelledby="overview-heading" className="flex flex-col gap-6">
      <h2 id="overview-heading" className="sr-only">
        Overview
      </h2>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1">
          <span className="text-sm text-content-muted">Credit</span>
          <span className="font-heading text-5xl font-semibold tabular-nums tracking-tight text-content-strong md:text-6xl">
            <CountingBalance microDollars={props.balanceMicroDollars} />
          </span>
          <p className="text-content-muted">{creditLine(props.dailyCostMicroDollars, wholeDays)}</p>
        </div>
        {props.action}
      </div>
      {isLowBalance(days) && (
        <p role="status" className="text-warning">
          Under {LOW_BALANCE_DAYS} days left. Top up now so your pinned contracts keep their images stored.
        </p>
      )}
      <History days={props.usageDays} />
      {props.topUp}
    </section>
  )
}
