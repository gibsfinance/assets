import { fireEvent, render, screen, cleanup } from '@testing-library/react'
import { describe, expect, it, vi, afterEach } from 'vitest'
import type { Pin } from '../account/pins-api'
import PinnedContracts, { type PinnedContractsProps } from './PinnedContracts'

const pin: Pin = {
  chainId: 8453,
  address: '0x7e6E0F1d8C54D2F9a6c8B0E5f2d1C3A4B5e6F708',
  name: null,
  standard: null,
  pinnedAt: '2026-12-10T10:00:00Z',
  itemsStored: 1234,
  bytesStored: 2_400_000,
  lastInvalidatedAt: null,
  dailyCostMicroDollars: 200_000,
}

const ready = (overrides: Partial<Extract<PinnedContractsProps, { status: 'ready' }>> = {}): PinnedContractsProps => ({
  status: 'ready',
  pins: [pin],
  removingKey: null,
  removeError: null,
  onRemove: () => undefined,
  ...overrides,
})

afterEach(cleanup)

describe('PinnedContracts', () => {
  it('says the list is loading and shows a failure as an alert', () => {
    const { rerender } = render(<PinnedContracts status="loading" />)
    expect(screen.getByText('Loading your pinned collections…')).toBeTruthy()
    rerender(<PinnedContracts status="error" />)
    expect(screen.getByRole('alert')).toHaveProperty('textContent', expect.stringContaining('could not be loaded'))
  })
  it('invites a first pin when nothing is pinned', () => {
    render(<PinnedContracts {...ready({ pins: [] })} />)
    expect(screen.getByText(/No collections pinned yet/)).toBeTruthy()
  })
  it('shows the chain, the short address, the stats and the cost of each pin', () => {
    render(<PinnedContracts {...ready()} />)
    expect(screen.getByText('Base')).toBeTruthy()
    expect(screen.getByText('0x7e6E0F1d...e6F708')).toBeTruthy()
    expect(screen.getByText('Standard not recorded')).toBeTruthy()
    expect(screen.getByText('1,234')).toBeTruthy()
    expect(screen.getByText('2.3 MB')).toBeTruthy()
    expect(screen.getByText('Never')).toBeTruthy()
    expect(screen.getByText('$0.20 a day ›')).toBeTruthy()
  })
  it('shows the date of the last invalidation when there was one', () => {
    render(<PinnedContracts {...ready({ pins: [{ ...pin, lastInvalidatedAt: '2026-12-20T08:00:00Z' }] })} />)
    expect(screen.queryByText('Never')).toBeNull()
    expect(screen.getByText(new Date('2026-12-20T08:00:00Z').toLocaleDateString())).toBeTruthy()
  })
  it('swaps a preview image that fails to load for a plain tile', () => {
    const { container } = render(<PinnedContracts {...ready()} />)
    const images = container.querySelectorAll('img')
    expect(images).toHaveLength(3)
    expect(images[0].getAttribute('src')).toContain(`/image/8453/${pin.address}/1`)
    fireEvent.error(images[0])
    expect(container.querySelectorAll('img')).toHaveLength(2)
  })
  it('asks twice before removing, and the second step removes the pin', () => {
    const onRemove = vi.fn()
    render(<PinnedContracts {...ready({ onRemove })} />)
    fireEvent.click(screen.getByText(/a day ›/).closest('summary') as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(screen.getByText(/Stop pinning 0x7e6E0F1d/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stop pinning' }))
    expect(onRemove).toHaveBeenCalledWith(pin)
  })
  it('keeps the pin when the person changes their mind', () => {
    const onRemove = vi.fn()
    render(<PinnedContracts {...ready({ onRemove })} />)
    fireEvent.click(screen.getByText(/a day ›/).closest('summary') as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    fireEvent.click(screen.getByRole('button', { name: 'Keep pinning' }))
    expect(onRemove).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy()
  })
  it('disables the confirmation while this pin is being removed', () => {
    render(<PinnedContracts {...ready({ removingKey: `8453:${pin.address}` })} />)
    fireEvent.click(screen.getByText(/a day ›/).closest('summary') as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(screen.getByRole('button', { name: 'Stopping…' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: 'Keep pinning' })).toHaveProperty('disabled', true)
  })
  it('titles a named pin with its name and keeps the short address beneath it', () => {
    render(<PinnedContracts {...ready({ pins: [{ ...pin, name: 'Azuki' }] })} />)
    expect(screen.getByText('Azuki')).toBeTruthy()
    expect(screen.getByText('0x7e6E0F1d...e6F708')).toBeTruthy()
  })
  it('shows a refused removal as an alert', () => {
    render(<PinnedContracts {...ready({ removeError: 'Try again.' })} />)
    expect(screen.getByRole('alert')).toHaveProperty('textContent', expect.stringContaining('Try again.'))
  })
})
