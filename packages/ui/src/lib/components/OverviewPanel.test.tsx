import { render, screen, cleanup } from '@testing-library/react'
import { describe, expect, it, afterEach } from 'vitest'
import OverviewPanel from './OverviewPanel'
import type { UsageDay } from '../account/pins-api'

const usageDay = (day: string, balanceMicroDollars: number): UsageDay => ({
  day,
  chargedMicroDollars: 500_000,
  contractsPinned: 1,
  itemsStored: 10,
  bytesStored: 100,
  balanceMicroDollars,
})

const threeActiveDays = [
  usageDay('2026-12-25', 12_500_000),
  usageDay('2026-12-26', 12_500_000),
  usageDay('2026-12-27', 12_500_000),
]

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
  it('shows the balance, the days it lasts at the daily cost, and the chart once there are three active days', () => {
    render(
      <OverviewPanel
        status="ready"
        balanceMicroDollars={12_500_000}
        dailyCostMicroDollars={500_000}
        usageDays={threeActiveDays}
      />,
    )
    expect(screen.getByText('$12.50')).toBeTruthy()
    expect(screen.getByText('25 days')).toBeTruthy()
    expect(screen.getByText('$0.50 a day')).toBeTruthy()
    expect(screen.getByRole('img', { name: /Balance and spend over 3 days/ })).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
  })
  it('replaces the chart with one sentence while there is too little history', () => {
    render(
      <OverviewPanel
        status="ready"
        balanceMicroDollars={12_500_000}
        dailyCostMicroDollars={500_000}
        usageDays={[usageDay('2026-12-27', 12_500_000)]}
      />,
    )
    expect(screen.getByText('The balance chart appears after 3 days of activity.')).toBeTruthy()
    expect(screen.queryByRole('img')).toBeNull()
  })
  it('starts the chart at the first day of activity, not at the first row', () => {
    const quietDays = [
      { ...usageDay('2026-12-20', 0), chargedMicroDollars: 0 },
      { ...usageDay('2026-12-21', 0), chargedMicroDollars: 0 },
    ]
    render(
      <OverviewPanel
        status="ready"
        balanceMicroDollars={12_500_000}
        dailyCostMicroDollars={500_000}
        usageDays={[...quietDays, ...threeActiveDays]}
      />,
    )
    expect(screen.getByRole('img', { name: /over 3 days/ })).toBeTruthy()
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
  it('tells a new account with no balance what to do first', () => {
    render(<OverviewPanel status="ready" balanceMicroDollars={0} dailyCostMicroDollars={0} usageDays={[]} />)
    expect(screen.getByText('Add credit below, then pin a contract to store its item images.')).toBeTruthy()
  })
  it('places the top-up section inside the summary', () => {
    render(
      <OverviewPanel
        status="ready"
        balanceMicroDollars={1_000_000}
        dailyCostMicroDollars={0}
        usageDays={[]}
        topUp={<p>Top-up form</p>}
      />,
    )
    expect(screen.getByText('Top-up form')).toBeTruthy()
  })
})
