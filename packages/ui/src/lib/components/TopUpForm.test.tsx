import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import TopUpForm from './TopUpForm'

const idle = { pending: false, error: null, notice: null, networkName: 'Base' }

afterEach(() => {
  cleanup()
})

describe('TopUpForm', () => {
  it('submits the default amount of 10 dollars', () => {
    const onSubmit = vi.fn()
    render(<TopUpForm {...idle} onSubmit={onSubmit} />)
    fireEvent.click(screen.getByRole('button', { name: 'Top up' }))
    expect(onSubmit).toHaveBeenCalledWith(10)
  })

  it('refuses an amount under the minimum, with an alert, and submits nothing', () => {
    const onSubmit = vi.fn()
    render(<TopUpForm {...idle} onSubmit={onSubmit} />)
    fireEvent.change(screen.getByLabelText(/Or another amount/), { target: { value: '0.5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Top up' }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('whole cents from $1 to $1,000')
  })

  it('clears the alert and submits once the amount is valid', () => {
    const onSubmit = vi.fn()
    render(<TopUpForm {...idle} onSubmit={onSubmit} />)
    fireEvent.change(screen.getByLabelText(/Or another amount/), { target: { value: 'nope' } })
    fireEvent.click(screen.getByRole('button', { name: 'Top up' }))
    fireEvent.change(screen.getByLabelText(/Or another amount/), { target: { value: '2.50' } })
    fireEvent.click(screen.getByRole('button', { name: 'Top up' }))
    expect(onSubmit).toHaveBeenCalledWith(2.5)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('disables the button and says so while a payment is waiting', () => {
    render(<TopUpForm {...idle} pending onSubmit={vi.fn()} />)
    const button = screen.getByRole('button', { name: 'Waiting for your wallet…' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
  })

  it('fills the amount from a preset, marks it pressed, and clears a refusal', () => {
    render(<TopUpForm {...idle} onSubmit={vi.fn()} />)
    const input = screen.getByLabelText(/Or another amount/) as HTMLInputElement
    fireEvent.change(input, { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: 'Top up' }))
    expect(screen.getByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '$25' }))
    expect(input.value).toBe('25')
    expect(screen.getByRole('button', { name: '$25' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('alert')).toBeNull()
  })
  it('names the payment network generically while billing does not say which one', () => {
    render(<TopUpForm {...idle} networkName={null} onSubmit={vi.fn()} />)
    expect(screen.getByText('The payment settles on the payment network.')).toBeTruthy()
  })
  it('shows an error and a notice from the last payment', () => {
    render(
      <TopUpForm
        pending={false}
        error="The payment was not completed."
        notice="Credit added."
        networkName="Base"
        onSubmit={vi.fn()}
      />,
    )
    expect(screen.getByRole('alert').textContent).toBe('The payment was not completed.')
    expect(screen.getByRole('status').textContent).toBe('Credit added.')
  })
})
