import { fireEvent, render, screen, cleanup } from '@testing-library/react'
import { describe, expect, it, vi, afterEach } from 'vitest'
import SignInPanel from './SignInPanel'

afterEach(cleanup)

describe('SignInPanel', () => {
  it('states what pinning buys and connects when the button is pressed', () => {
    const onSignIn = vi.fn()
    render(<SignInPanel pending={false} error={null} onSignIn={onSignIn} />)
    expect(screen.getByRole('heading', { level: 1 })).toHaveProperty(
      'textContent',
      expect.stringContaining('Keep every item image'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Connect wallet and sign in' }))
    expect(onSignIn).toHaveBeenCalledTimes(1)
  })
  it('disables the button and says so while the wallet is asked', () => {
    render(<SignInPanel pending error={null} onSignIn={() => undefined} />)
    expect(screen.getByRole('button', { name: 'Waiting for your wallet…' })).toHaveProperty('disabled', true)
  })
  it('shows the refusal as an alert', () => {
    render(<SignInPanel pending={false} error="Try again." onSignIn={() => undefined} />)
    expect(screen.getByRole('alert')).toHaveProperty('textContent', expect.stringContaining('Try again.'))
  })
})
