/**
 * @module utils/spend-chart
 * Turns a run of daily usage into SVG geometry: one bar per day for the spend and one line, with its area,
 * for the balance. Both scales start at zero. A bar's height is its share of the largest day, within the lowest fifth.
 */
import type { UsageDay } from '../account/pins-api'

/** Spend bars fill only this share of the chart's height, on their own scale, so the balance line keeps the frame. */
const SPEND_BAND_SHARE = 0.2

/** One day's spend bar, in the chart's own coordinates. */
export type SpendBar = { day: string; x: number; y: number; width: number; height: number }

/** The bars, the balance line and its area, and the two peaks the legend names. */
export type SpendChartGeometry = {
  bars: SpendBar[]
  balancePath: string
  balanceAreaPath: string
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
  if (days.length === 0)
    return { bars: [], balancePath: '', balanceAreaPath: '', peakSpendMicroDollars, peakBalanceMicroDollars }
  const slot = size.width / days.length
  const barWidth = slot * 0.6
  const centre = (index: number): number => index * slot + slot / 2
  const bars = days.map((day, index): SpendBar => {
    const height = size.height * SPEND_BAND_SHARE * shareOfPeak(day.chargedMicroDollars, peakSpendMicroDollars)
    return { day: day.day, x: index * slot + (slot - barWidth) / 2, y: size.height - height, width: barWidth, height }
  })
  const points = days.map((day, index) => {
    const y = size.height * (1 - shareOfPeak(day.balanceMicroDollars, peakBalanceMicroDollars))
    return `${index === 0 ? 'M' : 'L'}${centre(index).toFixed(2)} ${y.toFixed(2)}`
  })
  const balancePath = points.join(' ')
  const balanceAreaPath = `${balancePath} L${centre(days.length - 1).toFixed(2)} ${size.height} L${centre(0).toFixed(2)} ${size.height} Z`
  return { bars, balancePath, balanceAreaPath, peakSpendMicroDollars, peakBalanceMicroDollars }
}
