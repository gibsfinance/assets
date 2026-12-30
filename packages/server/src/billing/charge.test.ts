import { describe, expect, it } from 'vitest'
import { dailyContractCostMicroDollars, daysInUtcMonth, decideGrace, utcDay } from './charge'

const DAY_MS = 24 * 60 * 60 * 1000
const DECEMBER = new Date('2026-12-27T12:00:00.000Z')

describe('utcDay', () => {
  it('names the UTC calendar day', () => {
    expect(utcDay(new Date('2026-12-31T23:59:59.999Z'))).toBe('2026-12-31')
  })
})

describe('daysInUtcMonth', () => {
  it('counts the days of the month, including February in a leap year', () => {
    expect(daysInUtcMonth(DECEMBER)).toBe(31)
    expect(daysInUtcMonth(new Date('2028-02-10T00:00:00.000Z'))).toBe(29)
    expect(daysInUtcMonth(new Date('2026-02-10T00:00:00.000Z'))).toBe(28)
  })
})

describe('dailyContractCostMicroDollars', () => {
  it('divides the monthly slot price over the days of the month, in whole micro-dollars', () => {
    // $10 over 31 days is 322,580.6 micro-dollars, rounded.
    expect(dailyContractCostMicroDollars({ slotMonthlyDollars: 10, now: DECEMBER })).toBe(322_581)
  })

  it('charges less per day in a longer month', () => {
    const february = dailyContractCostMicroDollars({ slotMonthlyDollars: 10, now: new Date('2026-02-01T00:00:00Z') })
    const december = dailyContractCostMicroDollars({ slotMonthlyDollars: 10, now: DECEMBER })
    expect(february).toBeGreaterThan(december)
  })
})

describe('decideGrace', () => {
  const GRACE_DAYS = 7

  it('clears grace while the balance is positive', () => {
    const started = new Date(DECEMBER.getTime() - 3 * DAY_MS)
    expect(
      decideGrace({ balanceMicroDollars: 1, graceStartedAt: started, now: DECEMBER, graceDays: GRACE_DAYS }),
    ).toEqual({ graceStartedAt: null, release: false })
  })

  it('starts grace the first time the balance is at or below zero', () => {
    expect(decideGrace({ balanceMicroDollars: 0, graceStartedAt: null, now: DECEMBER, graceDays: GRACE_DAYS })).toEqual(
      { graceStartedAt: DECEMBER, release: false },
    )
  })

  it('keeps the first start while grace has not run out', () => {
    const started = new Date(DECEMBER.getTime() - 6 * DAY_MS)
    expect(
      decideGrace({ balanceMicroDollars: -5, graceStartedAt: started, now: DECEMBER, graceDays: GRACE_DAYS }),
    ).toEqual({ graceStartedAt: started, release: false })
  })

  it('releases pins once grace has lasted the full period', () => {
    const started = new Date(DECEMBER.getTime() - GRACE_DAYS * DAY_MS)
    expect(
      decideGrace({ balanceMicroDollars: -5, graceStartedAt: started, now: DECEMBER, graceDays: GRACE_DAYS }),
    ).toEqual({ graceStartedAt: started, release: true })
  })
})
