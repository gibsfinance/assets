import { render, screen, cleanup } from '@testing-library/react'
import { describe, expect, it, afterEach } from 'vitest'
import SpendChart from './SpendChart'

const days = [
  {
    day: '2026-12-26',
    chargedMicroDollars: 0,
    contractsPinned: 0,
    itemsStored: 0,
    bytesStored: 0,
    balanceMicroDollars: 0,
  },
  {
    day: '2026-12-27',
    chargedMicroDollars: 500_000,
    contractsPinned: 1,
    itemsStored: 0,
    bytesStored: 0,
    balanceMicroDollars: 10_000_000,
  },
]

afterEach(cleanup)

describe('SpendChart', () => {
  it('says so when there is no usage', () => {
    render(<SpendChart days={[]} />)
    expect(screen.getByText('No usage recorded yet.')).toBeTruthy()
  })
  it('names both peaks and the first and last day in the chart and its legend', () => {
    const { container } = render(<SpendChart days={days} />)
    expect(screen.getByRole('img').getAttribute('aria-label')).toBe(
      'Balance and spend over 2 days. Peak balance $10.00. Peak spend $0.50 in a day.',
    )
    expect(screen.getByText('Balance from $0, peak $10.00')).toBeTruthy()
    expect(screen.getByText('Spend a day from $0, peak $0.50')).toBeTruthy()
    expect(screen.getByText('Dec 26 to Dec 27')).toBeTruthy()
    expect(container.querySelectorAll('rect')).toHaveLength(2)
    expect(container.querySelector('path')).not.toBeNull()
  })
  it('draws no balance line when there are no days', () => {
    const { container } = render(<SpendChart days={[]} />)
    expect(container.querySelector('path')).toBeNull()
  })
})
