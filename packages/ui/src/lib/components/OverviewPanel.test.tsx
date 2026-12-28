import { render, screen, cleanup } from '@testing-library/react'
import { describe, expect, it, afterEach } from 'vitest'
import OverviewPanel from './OverviewPanel'

const usageDay = {
  day: '2026-12-27',
  chargedMicroDollars: 500_000,
  contractsPinned: 1,
  itemsStored: 10,
  bytesStored: 100,
  balanceMicroDollars: 12_500_000,
}

afterEach(cleanup)

describe('OverviewPanel', () => {
  it('says the balance is loading', () => {
    render(<OverviewPanel status="loading" />)
    expect(screen.getByText('Loading your balance…')).toBeTruthy()
  })
  it('shows a failure as an alert', () => {
    render(<OverviewPanel status="error" />)
    expect(screen.getByRole('alert')).toHaveProperty('textContent', expect.stringContaining('could not be loaded'))
  })
  it('shows the balance, the days it lasts at the daily cost, and the chart', () => {
    render(
      <OverviewPanel
        status="ready"
        balanceMicroDollars={12_500_000}
        dailyCostMicroDollars={500_000}
        usageDays={[usageDay]}
      />,
    )
    expect(screen.getByText('$12.50')).toBeTruthy()
    expect(screen.getByText('25 days')).toBeTruthy()
    expect(screen.getByText('$0.50 a day')).toBeTruthy()
    expect(screen.getByRole('img', { name: /Spend and balance over 1 day/ })).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
  })
  it('warns in text when fewer than seven days are left', () => {
    render(
      <OverviewPanel status="ready" balanceMicroDollars={2_000_000} dailyCostMicroDollars={500_000} usageDays={[]} />,
    )
    expect(screen.getByRole('status')).toHaveProperty('textContent', expect.stringContaining('Under 7 days left'))
    expect(screen.getByText('4 days')).toBeTruthy()
  })
  it('says there are no days to count when nothing is pinned', () => {
    render(<OverviewPanel status="ready" balanceMicroDollars={1_000_000} dailyCostMicroDollars={0} usageDays={[]} />)
    expect(screen.getByText('No pins yet')).toBeTruthy()
  })
})
