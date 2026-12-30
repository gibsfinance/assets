import { describe, expect, it } from 'vitest'
import { daysSinceFirstActivity } from './account'
import type { UsageDay } from '../account/pins-api'

const row = (day: string, balanceMicroDollars: number, chargedMicroDollars: number): UsageDay => ({
  day,
  chargedMicroDollars,
  contractsPinned: 0,
  itemsStored: 0,
  bytesStored: 0,
  balanceMicroDollars,
})

describe('daysSinceFirstActivity', () => {
  it('drops the quiet days before the first balance or charge', () => {
    const rows = [row('2026-12-01', 0, 0), row('2026-12-02', 5_000_000, 0), row('2026-12-03', 5_000_000, 1)]
    expect(daysSinceFirstActivity(rows).map((day) => day.day)).toEqual(['2026-12-02', '2026-12-03'])
  })
  it('keeps every row when the first day already has activity', () => {
    const rows = [row('2026-12-01', 0, 2), row('2026-12-02', 0, 0)]
    expect(daysSinceFirstActivity(rows)).toHaveLength(2)
  })
  it('returns no days when the account has never had a balance or a charge', () => {
    expect(daysSinceFirstActivity([row('2026-12-01', 0, 0)])).toEqual([])
  })
})
