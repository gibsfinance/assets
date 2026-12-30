import { fireEvent, render, screen, cleanup } from '@testing-library/react'
import { describe, expect, it, vi, afterEach } from 'vitest'
import AddContractForm, { type AddContractFormProps } from './AddContractForm'
import { PIN_CHAINS } from '../utils/pins'

// The form reads its chains from the server; the tests give it the short list instead.
vi.mock('../hooks/useItemChains', () => ({ useItemChains: () => PIN_CHAINS }))

const ADDRESS = '0x7e6E0F1d8C54D2F9a6c8B0E5f2d1C3A4B5e6F708'

const props = (overrides: Partial<AddContractFormProps> = {}): AddContractFormProps => ({
  preview: { status: 'idle' },
  pending: false,
  error: null,
  onDraftChange: vi.fn(),
  onSubmit: vi.fn(),
  ...overrides,
})

const trigger = () => document.querySelector('[aria-haspopup="menu"]') as HTMLElement

afterEach(cleanup)

describe('AddContractForm', () => {
  it('shows no help text before an address is typed, and keeps the button off', () => {
    const { container } = render(<AddContractForm {...props()} />)
    expect(container.querySelector('#pin-address-help')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: 'Pin contract' })).toHaveProperty('disabled', true)
  })
  it('reports a complete address as a draft and an incomplete one as no draft', () => {
    const onDraftChange = vi.fn()
    render(<AddContractForm {...props({ onDraftChange })} />)
    const field = screen.getByLabelText('Contract address')
    fireEvent.change(field, { target: { value: '0x12' } })
    expect(onDraftChange).toHaveBeenLastCalledWith(null)
    expect(screen.getByRole('alert')).toHaveProperty('textContent', expect.stringContaining('42 characters'))
    fireEvent.change(field, { target: { value: ADDRESS } })
    expect(onDraftChange).toHaveBeenLastCalledWith({ chainId: 1, address: ADDRESS })
    expect(screen.queryByRole('alert')).toBeNull()
  })
  it('passes the new chain with the typed address when the chain changes', () => {
    const onDraftChange = vi.fn()
    render(<AddContractForm {...props({ onDraftChange })} />)
    fireEvent.change(screen.getByLabelText('Contract address'), { target: { value: ADDRESS } })
    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Base' }))
    expect(onDraftChange).toHaveBeenLastCalledWith({ chainId: 8453, address: ADDRESS })
  })
  it('shows the standard and the daily cost, and names the cost on the button', () => {
    const onSubmit = vi.fn()
    render(
      <AddContractForm
        {...props({ preview: { status: 'ready', standard: 'ERC-721', dailyCostMicroDollars: 300_000 }, onSubmit })}
      />,
    )
    fireEvent.change(screen.getByLabelText('Contract address'), { target: { value: ADDRESS } })
    expect(screen.getByText('ERC-721')).toBeTruthy()
    expect(screen.getByText('$0.30 a day')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Pin for $0.30 a day' }))
    expect(onSubmit).toHaveBeenCalledWith({ chainId: 1, address: ADDRESS })
  })
  it('shows the check while it runs and the failure when it fails', () => {
    const { rerender } = render(<AddContractForm {...props({ preview: { status: 'loading' } })} />)
    expect(screen.getByText('Checking the contract…')).toBeTruthy()
    rerender(<AddContractForm {...props({ preview: { status: 'error' } })} />)
    expect(screen.getByText(/could not be checked/)).toBeTruthy()
  })
  it('refuses to pin a contract with no token standard', () => {
    render(<AddContractForm {...props({ preview: { status: 'ready', standard: null, dailyCostMicroDollars: 0 } })} />)
    expect(screen.getByText(/No token standard was detected/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Pin contract' })).toHaveProperty('disabled', true)
  })
  it('does not submit when the form is sent with no draft or no confirmed preview', () => {
    const onSubmit = vi.fn()
    const { container } = render(<AddContractForm {...props({ onSubmit })} />)
    fireEvent.submit(container.querySelector('form') as HTMLFormElement)
    expect(onSubmit).not.toHaveBeenCalled()
  })
  it('shows that the pin is being written and any refusal', () => {
    render(
      <AddContractForm
        {...props({
          preview: { status: 'ready', standard: 'ERC-721', dailyCostMicroDollars: 300_000 },
          pending: true,
          error: 'Try again.',
        })}
      />,
    )
    expect(screen.getByRole('button', { name: 'Pinning…' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('alert')).toHaveProperty('textContent', expect.stringContaining('Try again.'))
  })
})
