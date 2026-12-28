import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import BalancePanel from './BalancePanel'

describe('BalancePanel', () => {
  it('shows a loading line while the balance is read', () => {
    render(<BalancePanel status="loading" />)
    expect(screen.getByText('Loading your balance…')).toBeTruthy()
  })

  it('shows an alert when the balance could not be read', () => {
    render(<BalancePanel status="error" />)
    expect(screen.getByRole('alert').textContent).toBe('Your balance could not be loaded.')
  })

  it('shows the balance, the last day spend, and the days left at that rate', () => {
    render(<BalancePanel status="ready" balanceMicroDollars={12_500_000} spentLastDayMicroDollars={500_000} />)
    expect(screen.getByText('$12.50')).toBeTruthy()
    expect(screen.getByText('$0.50')).toBeTruthy()
    expect(screen.getByText('25 days')).toBeTruthy()
  })

  it('says there are no pinned contracts yet when nothing was spent', () => {
    render(<BalancePanel status="ready" balanceMicroDollars={12_500_000} spentLastDayMicroDollars={0} />)
    expect(screen.getByText('no pinned contracts yet')).toBeTruthy()
  })

  it('uses the singular for one day', () => {
    render(<BalancePanel status="ready" balanceMicroDollars={1_500_000} spentLastDayMicroDollars={1_000_000} />)
    expect(screen.getByText('1 day')).toBeTruthy()
  })
})
