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

  it('shows a row of a kind it does not name as the server sent it', () => {
    render(
      <LedgerTable
        status="ready"
        rows={[
          {
            kind: 'refund',
            amountMicroDollars: 1_000_000,
            chain: null,
            transactionHash: null,
            createdAt: '2026-12-27T10:00:00Z',
          },
        ]}
      />,
    )
    expect(screen.getByText('refund')).toBeTruthy()
  })

  it('says so when there are no rows', () => {
    render(<LedgerTable status="ready" rows={[]} />)
    expect(screen.getByText('No credit has been added or spent yet.')).toBeTruthy()
  })

  it('shows each row with its amount, its chain name and a block explorer link, and no link when there is no transaction', () => {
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
    expect(screen.getByText('Top-up')).toBeTruthy()
    expect(screen.getByText('Charge')).toBeTruthy()
    expect(screen.getByText('$10.00')).toBeTruthy()
    expect(screen.getByText('Base')).toBeTruthy()
    expect(screen.getByTitle('0xabc').getAttribute('href')).toBe('https://basescan.org/tx/0xabc')
    expect(screen.getByText('-$0.50')).toBeTruthy()
    expect(screen.queryByText('—')).toBeNull()
  })
})
