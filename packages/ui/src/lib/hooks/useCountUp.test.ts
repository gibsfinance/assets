import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COUNT_UP_MS, easeOutCubic, useCountUp } from './useCountUp'

/** Frames the stubbed animation frame has queued and not yet run. */
let frames: FrameRequestCallback[] = []
/** The stubbed clock, in milliseconds. */
let clock = 0
/** Whether the stubbed preference asks for reduced motion. */
let reduceMotion = false

/** Runs the queued frames at `time`, as the browser would, and moves the clock there. */
const runFrames = (time: number) => {
  clock = time
  const queued = frames
  frames = []
  act(() => queued.forEach((callback) => callback(time)))
}

beforeEach(() => {
  frames = []
  clock = 0
  reduceMotion = false
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn((callback: FrameRequestCallback) => {
      frames.push(callback)
      return frames.length
    }),
  )
  vi.stubGlobal(
    'cancelAnimationFrame',
    vi.fn(() => {
      frames = []
    }),
  )
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: reduceMotion })),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('easeOutCubic', () => {
  it('starts at 0, ends at 1, and runs ahead of a straight line', () => {
    expect(easeOutCubic(0)).toBe(0)
    expect(easeOutCubic(1)).toBe(1)
    expect(easeOutCubic(0.5)).toBeGreaterThan(0.5)
  })
})

describe('useCountUp', () => {
  it('shows the first value at once and runs no frame', () => {
    const { result } = renderHook(({ value }) => useCountUp(value), { initialProps: { value: 10 } })
    expect(result.current).toBe(10)
    expect(frames).toHaveLength(0)
  })
  it('counts from the old value to the new one over the count time, eased', () => {
    const { result, rerender } = renderHook(({ value }) => useCountUp(value), { initialProps: { value: 10 } })
    rerender({ value: 30 })
    expect(result.current).toBe(10)
    runFrames(COUNT_UP_MS / 2)
    expect(result.current).toBeCloseTo(10 + 20 * easeOutCubic(0.5))
    runFrames(COUNT_UP_MS)
    expect(result.current).toBe(30)
    expect(frames).toHaveLength(0)
  })
  it('jumps straight to the new value under reduced motion', () => {
    reduceMotion = true
    const { result, rerender } = renderHook(({ value }) => useCountUp(value), { initialProps: { value: 10 } })
    rerender({ value: 30 })
    expect(result.current).toBe(30)
    expect(frames).toHaveLength(0)
  })
  it('counts on from the value on screen when a new target arrives mid-count', () => {
    const { result, rerender } = renderHook(({ value }) => useCountUp(value), { initialProps: { value: 10 } })
    rerender({ value: 30 })
    runFrames(COUNT_UP_MS / 2)
    const midway = result.current
    rerender({ value: 50 })
    runFrames(clock + COUNT_UP_MS)
    expect(midway).toBeGreaterThan(10)
    expect(result.current).toBe(50)
  })
  it('cancels the pending frame when the component goes away', () => {
    const { rerender, unmount } = renderHook(({ value }) => useCountUp(value), { initialProps: { value: 10 } })
    rerender({ value: 30 })
    expect(frames).toHaveLength(1)
    unmount()
    expect(frames).toHaveLength(0)
  })
})
