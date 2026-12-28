import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import SignInPanel from './SignInPanel'

describe('SignInPanel', () => {
  it('asks the wallet to sign in when the button is pressed', () => {
    const onSignIn = vi.fn()
    render(<SignInPanel pending={false} error={null} onSignIn={onSignIn} />)
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with wallet' }))
    expect(onSignIn).toHaveBeenCalledTimes(1)
  })

  it('disables the button while the wallet has not answered', () => {
    render(<SignInPanel pending error={null} onSignIn={vi.fn()} />)
    const button = screen.getByRole('button', { name: 'Waiting for your wallet…' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
  })

  it('shows the error from the last try', () => {
    render(<SignInPanel pending={false} error="No wallet was found." onSignIn={vi.fn()} />)
    expect(screen.getByRole('alert').textContent).toBe('No wallet was found.')
  })
})
