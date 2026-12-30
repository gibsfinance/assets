import { act, fireEvent, render, screen, cleanup } from '@testing-library/react'
import { describe, expect, it, vi, afterEach, beforeEach, afterAll } from 'vitest'
import SignInPanel from './SignInPanel'

const originalMatchMedia = window.matchMedia
const originalDecode = HTMLImageElement.prototype.decode

const stubReducedMotion = (matches: boolean) => {
  window.matchMedia = vi.fn().mockReturnValue({ matches }) as unknown as typeof window.matchMedia
}

/** Every picture decodes unless a test says otherwise. */
const decode = vi.fn<() => Promise<void>>()

const renderPanel = () => render(<SignInPanel pending={false} error={null} onSignIn={vi.fn()} />)

/** Lets the pending picture checks and the timers up to `ms` run, inside React's act. */
const settle = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

/** The grid's tiles, each a span holding one or two pictures. */
const tilesOf = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLElement>('.grid.grid-cols-4 > span'))

/** The picture each tile shows: the one that is not rising. */
const shownSources = (container: HTMLElement) =>
  tilesOf(container).map((tile) =>
    tile.querySelector('img:not(.animate-\\[mosaic-rise_450ms_ease-out_both\\])')?.getAttribute('src'),
  )

beforeEach(() => {
  vi.useFakeTimers()
  decode.mockReset()
  decode.mockResolvedValue(undefined)
  HTMLImageElement.prototype.decode = decode
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  HTMLImageElement.prototype.decode = originalDecode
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
      expect.stringContaining('Every item, instantly.'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Connect wallet and sign in' }))
    expect(onSignIn).toHaveBeenCalledTimes(1)
  })

  it('disables the button and says so while the wallet is asked', () => {
    render(<SignInPanel pending error={null} onSignIn={() => undefined} />)
    expect(screen.getByRole('button', { name: 'Waiting for your wallet…' })).toHaveProperty('disabled', true)
  })

  it('shows twelve tiles of item pictures from the production item route, each a different picture', async () => {
    stubReducedMotion(true)
    const { container } = renderPanel()
    await settle()
    const sources = shownSources(container)
    expect(sources).toHaveLength(12)
    expect(sources).toContain('https://gib.show/image/1/0xED5AF388653567Af2F388E6224dC7C4b3241C544/1')
    expect(sources.every((src) => src?.startsWith('https://gib.show/image/1/0x'))).toBe(true)
    expect(new Set(sources).size).toBe(12)
  })

  it('leaves out a picture the browser will not decode, so no tile shows it', async () => {
    stubReducedMotion(true)
    decode.mockImplementation(function (this: HTMLImageElement) {
      return this.src.endsWith('/1') ? Promise.reject(new Error('refused')) : Promise.resolve()
    })
    const { container } = renderPanel()
    await settle()
    expect(shownSources(container).some((src) => src?.endsWith('/1'))).toBe(false)
    expect(shownSources(container)).toHaveLength(12)
  })

  it('removes a picture that fails to load, leaving the plain tile', async () => {
    stubReducedMotion(true)
    const { container } = renderPanel()
    await settle()
    const count = container.querySelectorAll('img').length
    fireEvent.error(container.querySelector('img') as HTMLImageElement)
    expect(container.querySelectorAll('img')).toHaveLength(count - 1)
  })

  it('shows the placeholder tiles until the pictures have been checked', () => {
    stubReducedMotion(true)
    const { container } = renderPanel()
    expect(container.querySelectorAll('img')).toHaveLength(0)
    expect(tilesOf(container)).toHaveLength(12)
  })

  it('keeps the shown picture opaque while the new one rises over it, and then leaves only the new one', async () => {
    stubReducedMotion(false)
    const random = vi.spyOn(Math, 'random').mockReturnValue(0)
    const { container } = renderPanel()
    await settle()
    const before = shownSources(container)
    await settle(200)
    const risingTile = tilesOf(container).find((tile) => tile.querySelectorAll('img').length === 2)
    expect(risingTile).toBeDefined()
    const [shown, rising] = Array.from(risingTile?.querySelectorAll('img') ?? [])
    expect(shown.className).not.toContain('animate-')
    expect(rising.className).toContain('animate-')
    expect(shown.getAttribute('src')).toBe(before[tilesOf(container).indexOf(risingTile as HTMLElement)])
    await settle(1500)
    await settle(1000)
    expect(tilesOf(container).every((tile) => tile.querySelectorAll('img').length === 1)).toBe(true)
    random.mockRestore()
  })

  it('never leaves a tile without a picture on show, and never shows one picture on two tiles', async () => {
    stubReducedMotion(false)
    const { container } = renderPanel()
    for (let step = 0; step < 4; step += 1) {
      await settle(1000)
      await settle(5000)
      expect(tilesOf(container).every((tile) => tile.querySelector('img') !== null)).toBe(true)
      expect(new Set(shownSources(container)).size).toBe(12)
    }
  })

  it('skips a swap whose new picture will not decode, and the shown picture stays', async () => {
    stubReducedMotion(false)
    const { container } = renderPanel()
    await settle()
    decode.mockRejectedValue(new Error('refused'))
    await settle(5000)
    expect(container.querySelectorAll('img')).toHaveLength(12)
  })

  it('keeps the grid still when the person asks for reduced motion', async () => {
    stubReducedMotion(true)
    const { container } = renderPanel()
    await settle()
    const before = shownSources(container)
    await settle(60_000)
    expect(shownSources(container)).toEqual(before)
  })

  it('keeps the grid still where the browser has no media query support', async () => {
    window.matchMedia = undefined as unknown as typeof window.matchMedia
    const { container } = renderPanel()
    await settle()
    const before = shownSources(container)
    await settle(60_000)
    expect(shownSources(container)).toEqual(before)
  })

  it('shows the refusal as an alert', () => {
    render(<SignInPanel pending={false} error="Try again." onSignIn={() => undefined} />)
    expect(screen.getByRole('alert')).toHaveProperty('textContent', expect.stringContaining('Try again.'))
  })
})
