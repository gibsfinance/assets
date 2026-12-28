import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import LedgerTable from './LedgerTable'

describe('LedgerTable', () => {
  it('shows a loading line while the ledger is read', () => {
    render(<LedgerTable status="loading" />)
    expect(screen.getByText('Loading the ledger…')).toBeTruthy()
  })

  it('shows an alert when the ledger could not be read', () => {
    render(<LedgerTable status="error" />)
    expect(screen.getByRole('alert').textContent).toBe('The ledger could not be loaded.')
  })

  it('says so when there are no rows', () => {
    render(<LedgerTable status="ready" rows={[]} />)
    expect(screen.getByText('No credit has been added or spent yet.')).toBeTruthy()
  })

  it('shows each row with its amount, and a dash where the chain or transaction is missing', () => {
    render(
      <LedgerTable
        status="ready"
        rows={[
          {
            kind: 'top-up',
            amountMicroDollars: 10_000_000,
            chain: 'eip155:8453',
            transactionHash: '0xabc',
            createdAt: '2026-12-26T10:00:00.000Z',
          },
          {
            kind: 'charge',
            amountMicroDollars: -500_000,
            chain: null,
            transactionHash: null,
            createdAt: '2026-12-27T08:30:00.000Z',
          },
        ]}
      />,
    )
    expect(screen.getByText('top-up')).toBeTruthy()
    expect(screen.getByText('$10.00')).toBeTruthy()
    expect(screen.getByText('eip155:8453')).toBeTruthy()
    expect(screen.getByText('0xabc')).toBeTruthy()
    expect(screen.getByText('-$0.50')).toBeTruthy()
    expect(screen.getAllByText('—')).toHaveLength(2)
  })
})
