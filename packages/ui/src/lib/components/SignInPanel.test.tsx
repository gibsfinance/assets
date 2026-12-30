import { act, fireEvent, render, screen, cleanup } from '@testing-library/react'
import { describe, expect, it, vi, afterEach, beforeEach, afterAll } from 'vitest'
import SignInPanel from './SignInPanel'

const originalMatchMedia = window.matchMedia

const stubReducedMotion = (matches: boolean) => {
  window.matchMedia = vi.fn().mockReturnValue({ matches }) as unknown as typeof window.matchMedia
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

afterAll(() => {
  window.matchMedia = originalMatchMedia
})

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
  it('shows item pictures from the production item route, twelve tiles with two pictures each', () => {
    const { container } = render(<SignInPanel pending={false} error={null} onSignIn={vi.fn()} />)
    const sources = Array.from(container.querySelectorAll('img')).map((image) => image.getAttribute('src'))
    expect(sources).toContain('https://gib.show/image/1/0xED5AF388653567Af2F388E6224dC7C4b3241C544/1')
    expect(sources.every((src) => src?.startsWith('https://gib.show/image/1/0x'))).toBe(true)
    expect(sources).toHaveLength(24)
  })
  it('removes a picture that fails to load, leaving the plain tile', () => {
    const { container } = render(<SignInPanel pending={false} error={null} onSignIn={vi.fn()} />)
    const count = container.querySelectorAll('img').length
    fireEvent.error(container.querySelector('img') as HTMLImageElement)
    expect(container.querySelectorAll('img')).toHaveLength(count - 1)
  })
  it('cross-fades each tile between its two pictures on a staggered cycle when motion is allowed', () => {
    stubReducedMotion(false)
    const { container } = render(<SignInPanel pending={false} error={null} onSignIn={vi.fn()} />)
    const firstTileImages = () => container.querySelectorAll('img')
    const shownOpacity = () => Array.from(firstTileImages()).map((image) => image.className.includes('opacity-100'))
    expect(shownOpacity()[0]).toBe(true)
    act(() => {
      vi.advanceTimersByTime(4000 + 1)
    })
    expect(shownOpacity()[0]).toBe(false)
    expect(shownOpacity()[1]).toBe(true)
  })
  it('keeps the grid still when the person asks for reduced motion', () => {
    stubReducedMotion(true)
    const { container } = render(<SignInPanel pending={false} error={null} onSignIn={vi.fn()} />)
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(container.querySelectorAll('img')[0].className).toContain('opacity-100')
    expect(container.querySelectorAll('img')[1].className).toContain('opacity-0')
  })
  it('keeps the grid still where the browser has no media query support', () => {
    window.matchMedia = undefined as unknown as typeof window.matchMedia
    const { container } = render(<SignInPanel pending={false} error={null} onSignIn={vi.fn()} />)
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(container.querySelectorAll('img')[0].className).toContain('opacity-100')
  })
  it('shows the refusal as an alert', () => {
    render(<SignInPanel pending={false} error="Try again." onSignIn={() => undefined} />)
    expect(screen.getByRole('alert')).toHaveProperty('textContent', expect.stringContaining('Try again.'))
  })
})
