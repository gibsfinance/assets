import { describe, expect, it } from 'vitest'
import { RequestFailure, WalletMissingError, type LedgerRow } from '../account/account-api'
import {
  daysRemaining,
  describeAccountError,
  formatCost,
  formatDollars,
  parseTopUpDollars,
  spentLastDayMicroDollars,
} from './account'

const NOW_MS = Date.parse('2026-12-27T12:00:00.000Z')

const row = (amountMicroDollars: number, createdAt: string): LedgerRow => ({
  kind: 'charge',
  amountMicroDollars,
  chain: null,
  transactionHash: null,
  createdAt,
})

describe('formatDollars', () => {
  it('formats micro-dollars as US dollars with two decimals, with the sign before the symbol', () => {
    expect(formatDollars(12_500_000)).toBe('$12.50')
    expect(formatDollars(-100_000)).toBe('-$0.10')
  })
})

describe('spentLastDayMicroDollars', () => {
  it('totals only the charges made within the last 24 hours', () => {
    const rows = [
      row(-500_000, '2026-12-27T08:00:00.000Z'),
      row(-250_000, '2026-12-26T13:00:00.000Z'),
      row(-900_000, '2026-12-25T00:00:00.000Z'),
      { ...row(10_000_000, '2026-12-27T09:00:00.000Z'), kind: 'top-up' },
    ]
    expect(spentLastDayMicroDollars(rows, NOW_MS)).toBe(750_000)
  })

  it('is zero when there are no charges', () => {
    expect(spentLastDayMicroDollars([], NOW_MS)).toBe(0)
  })
})

describe('daysRemaining', () => {
  it('divides the balance by the spend per day', () => {
    expect(daysRemaining(12_500_000, 500_000)).toBe(25)
  })

  it('is null when nothing is spent, because there is no rate to divide by', () => {
    expect(daysRemaining(12_500_000, 0)).toBeNull()
  })
})

describe('parseTopUpDollars', () => {
  it.each([
    ['10', 10],
    [' 2.50 ', 2.5],
    ['1', 1],
    ['1000', 1000],
  ])('accepts %j as %d dollars', (input, dollars) => {
    expect(parseTopUpDollars(input)).toBe(dollars)
  })

  it.each(['0.99', '1000.01', '1.001', '1.', '.5', '-5', 'abc', ''])('refuses %j', (input) => {
    expect(parseTopUpDollars(input)).toBeNull()
  })
})

describe('describeAccountError', () => {
  it('names the missing wallet', () => {
    expect(describeAccountError(new WalletMissingError('none'))).toMatch(/No wallet was found/)
  })

  it('says the signature was refused for a 401', () => {
    expect(describeAccountError(new RequestFailure(401))).toMatch(/signature was refused/)
  })

  it('says no credit was added for a 402', () => {
    expect(describeAccountError(new RequestFailure(402))).toMatch(/No credit was added/)
  })

  it('falls back to a generic line for any other failure', () => {
    expect(describeAccountError(new RequestFailure(500))).toBe('Something went wrong. Try again.')
    expect(describeAccountError(new Error('boom'))).toBe('Something went wrong. Try again.')
  })
})

describe('formatCost', () => {
  it('shows a positive cost under one cent as a floor, so a real cost never reads as zero', () => {
    expect(formatCost(4_000)).toBe('< $0.01')
  })
  it('shows a cost of a cent or more in dollars, and a free cost as $0.00', () => {
    expect(formatCost(10_000)).toBe('$0.01')
    expect(formatCost(0)).toBe('$0.00')
  })
})
