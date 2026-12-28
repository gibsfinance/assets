/**
 * @module utils/spend-chart
 * Turns a run of daily usage into SVG geometry: one bar per day for the spend and one line for the balance.
 * Both scales start at zero, so a bar's height is its share of the largest day.
 */
import type { UsageDay } from '../account/pins-api'

/** One day's spend bar, in the chart's own coordinates. */
export type SpendBar = { day: string; x: number; y: number; width: number; height: number }

/** The bars and the balance line for a chart of the given size, and the two peaks the legend names. */
export type SpendChartGeometry = {
  bars: SpendBar[]
  balancePath: string
  peakSpendMicroDollars: number
  peakBalanceMicroDollars: number
}

/**
 * @param value - A day's amount.
 * @param peak - The largest amount in the run.
 * @returns The amount as a share of the peak, from 0 to 1 (0 when the peak is 0).
 */
const shareOfPeak = (value: number, peak: number): number => (peak > 0 ? value / peak : 0)

/**
 * Lays out the chart. An empty run gives no bars and no line.
 *
 * @param days - Usage rows, oldest first.
 * @param size - The chart's width and height in SVG units.
 * @returns The geometry, and the two peaks.
 */
export const buildSpendChart = (
  days: readonly UsageDay[],
  size: { width: number; height: number },
): SpendChartGeometry => {
  const peakSpendMicroDollars = Math.max(0, ...days.map((day) => day.chargedMicroDollars))
  const peakBalanceMicroDollars = Math.max(0, ...days.map((day) => day.balanceMicroDollars))
  const empty = { bars: [], balancePath: '', peakSpendMicroDollars, peakBalanceMicroDollars }
  if (days.length === 0) return empty
  const slot = size.width / days.length
  const barWidth = slot * 0.6
  const bars = days.map((day, index): SpendBar => {
    const height = size.height * shareOfPeak(day.chargedMicroDollars, peakSpendMicroDollars)
    return { day: day.day, x: index * slot + (slot - barWidth) / 2, y: size.height - height, width: barWidth, height }
  })
  const points = days.map((day, index) => {
    const y = size.height * (1 - shareOfPeak(day.balanceMicroDollars, peakBalanceMicroDollars))
    return `${index === 0 ? 'M' : 'L'}${(index * slot + slot / 2).toFixed(2)} ${y.toFixed(2)}`
  })
  return { bars, balancePath: points.join(' '), peakSpendMicroDollars, peakBalanceMicroDollars }
}
