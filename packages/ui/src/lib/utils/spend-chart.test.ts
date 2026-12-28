import { describe, expect, it } from 'vitest'
import type { UsageDay } from '../account/pins-api'
import { buildSpendChart } from './spend-chart'

const day = (date: string, charged: number, balance: number): UsageDay => ({
  day: date,
  chargedMicroDollars: charged,
  contractsPinned: 0,
  itemsStored: 0,
  bytesStored: 0,
  balanceMicroDollars: balance,
})

describe('buildSpendChart', () => {
  it('draws nothing for no days', () => {
    expect(buildSpendChart([], { width: 100, height: 50 })).toEqual({
      bars: [],
      balancePath: '',
      balanceAreaPath: '',
      peakSpendMicroDollars: 0,
      peakBalanceMicroDollars: 0,
    })
  })
  it('scales bars and the balance line from zero to the peak', () => {
    const chart = buildSpendChart([day('2026-12-01', 0, 0), day('2026-12-02', 500_000, 10_000_000)], {
      width: 100,
      height: 50,
    })
    expect(chart.bars[0]).toMatchObject({ day: '2026-12-01', height: 0, y: 50 })
    // Spend bars use the lowest fifth of the 50-unit chart, so the tallest is 10 high.
    expect(chart.bars[1]).toMatchObject({ day: '2026-12-02', height: 10, y: 40 })
    expect(chart.balancePath).toBe('M25.00 50.00 L75.00 0.00')
    expect(chart.peakSpendMicroDollars).toBe(500_000)
    expect(chart.peakBalanceMicroDollars).toBe(10_000_000)
  })
  it('keeps a flat zero line when nothing was ever charged or held', () => {
    const chart = buildSpendChart([day('2026-12-01', 0, 0)], { width: 40, height: 20 })
    expect(chart.bars[0]).toMatchObject({ height: 0, y: 20 })
    expect(chart.balancePath).toBe('M20.00 20.00')
  })
})
