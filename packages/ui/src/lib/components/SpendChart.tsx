import type { UsageDay } from '../account/pins-api'
import { formatCost, formatDollars } from '../utils/account'
import { formatDayCount } from '../utils/pins'
import { buildSpendChart } from '../utils/spend-chart'

/** The chart's props: the usage rows, oldest first. */
export type SpendChartProps = { days: readonly UsageDay[] }

/** Coordinates the chart is drawn in. The SVG stretches to the column, so only the proportions matter. */
const CHART_WIDTH = 640
const CHART_HEIGHT = 200

/**
 * @param day - A day in `YYYY-MM-DD` form, read as UTC so the date does not shift with the viewer's zone.
 * @returns A short date such as `Dec 3`.
 */
const formatUsageDay = (day: string): string =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

/**
 * The balance as the main line, with a soft area under it, and the daily spend as quiet bars behind it. Both start
 * at zero. The legend names each peak, so a reader does not have to guess the scale.
 *
 * @param props - The usage rows, oldest first.
 */
export default function SpendChart({ days }: SpendChartProps) {
  if (days.length === 0) return <p className="text-content-subtle">No usage recorded yet.</p>
  const chart = buildSpendChart(days, { width: CHART_WIDTH, height: CHART_HEIGHT })
  const peakSpend = formatCost(chart.peakSpendMicroDollars)
  const peakBalance = formatDollars(chart.peakBalanceMicroDollars)
  return (
    <figure className="flex flex-col gap-3">
      <svg
        viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Balance and spend over ${formatDayCount(days.length)}. Peak balance ${peakBalance}. Peak spend ${peakSpend} in a day.`}
        className="h-56 w-full overflow-visible">
        <line x1={0} x2={CHART_WIDTH} y1={CHART_HEIGHT} y2={CHART_HEIGHT} className="stroke-border-subtle" />
        {chart.bars.map((bar) => (
          <rect key={bar.day} x={bar.x} y={bar.y} width={bar.width} height={bar.height} className="fill-surface-active">
            <title>{formatUsageDay(bar.day)}</title>
          </rect>
        ))}
        {chart.balancePath !== '' && (
          <>
            <path d={chart.balanceAreaPath} className="fill-accent-content opacity-10" />
            <path
              d={chart.balancePath}
              fill="none"
              strokeWidth={3}
              vectorEffect="non-scaling-stroke"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="stroke-accent-content"
            />
          </>
        )}
      </svg>
      <figcaption className="flex flex-wrap justify-between gap-x-6 gap-y-2 text-sm text-content-muted">
        <span className="flex flex-wrap gap-x-6 gap-y-2">
          <span className="flex items-center gap-2 whitespace-nowrap">
            <span aria-hidden="true" className="h-0.5 w-4 rounded-full bg-accent-content" />
            Balance from $0, peak {peakBalance}
          </span>
          <span className="flex items-center gap-2 whitespace-nowrap">
            <span aria-hidden="true" className="size-2.5 rounded-sm bg-surface-active" />
            Spend a day from $0, peak {peakSpend}
          </span>
        </span>
        <span className="whitespace-nowrap tabular-nums">
          {formatUsageDay(days[0].day)} to {formatUsageDay(days[days.length - 1].day)}
        </span>
      </figcaption>
    </figure>
  )
}
