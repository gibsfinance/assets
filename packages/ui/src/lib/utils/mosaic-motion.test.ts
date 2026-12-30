import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  beginSwap,
  finishSwap,
  initialTiles,
  pickWaveShape,
  replaceTile,
  startMosaicMotion,
  tileCountFor,
  waveDistances,
  wavePauseMs,
  WAVE_JITTER_MS,
  WAVE_PAUSE_MAX_MS,
  WAVE_PAUSE_MIN_MS,
  WAVE_SHAPES,
  WAVE_STEP_MS,
} from './mosaic-motion'

describe('tileCountFor and initialTiles', () => {
  it('shows twelve tiles from a larger pool, and one per picture from a smaller one', () => {
    expect(tileCountFor(24)).toBe(12)
    expect(tileCountFor(5)).toBe(5)
    expect(initialTiles(5)).toEqual([0, 1, 2, 3, 4])
  })

  it('starts every tile on a different picture spread across the pool', () => {
    const tiles = initialTiles(24)
    expect(tiles).toHaveLength(12)
    expect(new Set(tiles).size).toBe(12)
    expect(tiles[1]).toBe(2)
  })
})

describe('replaceTile', () => {
  it('puts a picture no tile shows on the chosen tile', () => {
    expect(replaceTile([0, 2], 0, 4, () => 0)).toEqual([1, 2])
  })

  it('never repeats a picture on screen, whatever the random source returns', () => {
    for (const value of [0, 0.3, 0.6, 0.999]) {
      const next = replaceTile([0, 1, 2, 3], 2, 8, () => value)
      expect(new Set(next).size).toBe(4)
    }
  })

  it('changes nothing when every picture in the pool is on screen', () => {
    const pictures = [0, 1]
    expect(replaceTile(pictures, 0, 2, () => 0)).toBe(pictures)
  })
})

describe('beginSwap and finishSwap', () => {
  it('starts nothing when the picture is already shown or already rising', () => {
    const shown = { shown: 'a', incoming: null }
    expect(beginSwap(shown, 'a')).toBe(shown)
    const rising = { shown: 'a', incoming: 'b' }
    expect(beginSwap(rising, 'b')).toBe(rising)
  })

  it('keeps the shown picture opaque and lets the new one rise over it', () => {
    expect(beginSwap({ shown: 'a', incoming: null }, 'b')).toEqual({ shown: 'a', incoming: 'b' })
  })

  it('makes the rising picture the one on show once the rise ends', () => {
    expect(finishSwap({ shown: 'a', incoming: 'b' })).toEqual({ shown: 'b', incoming: null })
    expect(finishSwap({ shown: 'a', incoming: null })).toEqual({ shown: 'a', incoming: null })
  })
})

describe('startMosaicMotion', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('moves one random tile to a free picture every scatter interval until stopped', () => {
    const update = vi.fn()
    const stop = startMosaicMotion({ motion: 'scattered', poolSize: 4, tileCount: 2, update, random: () => 0 })
    vi.advanceTimersByTime(1600)
    expect(update).toHaveBeenCalledTimes(1)
    const change = update.mock.calls[0][0] as (current: readonly number[]) => readonly number[]
    expect(change([0, 2])).toEqual([1, 2])
    stop()
    vi.advanceTimersByTime(10_000)
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('sweeps every tile to a free picture on a random wave, then pauses before the next', () => {
    const update = vi.fn()
    const stop = startMosaicMotion({ motion: 'wave', poolSize: 12, tileCount: 12, update, random: () => 0 })
    vi.advanceTimersByTime(WAVE_STEP_MS * 3 + WAVE_JITTER_MS)
    expect(update).toHaveBeenCalledTimes(12)
    vi.advanceTimersByTime(WAVE_PAUSE_MIN_MS)
    expect(update).toHaveBeenCalledTimes(24)
    stop()
  })

  it('gives every change of a wave a different tile', () => {
    const update = vi.fn()
    const stop = startMosaicMotion({ motion: 'wave', poolSize: 24, tileCount: 12, update, random: () => 0.5 })
    vi.advanceTimersByTime(WAVE_STEP_MS * 12)
    const pictures = Array.from({ length: 12 }, (_, tile) => tile)
    const changed = update.mock.calls.reduce<readonly number[]>(
      (current, [change]) => (change as (current: readonly number[]) => readonly number[])(current),
      pictures,
    )
    expect(new Set(changed).size).toBe(12)
    stop()
  })

  it('stops a wave that is still sweeping when it is stopped', () => {
    const update = vi.fn()
    const stop = startMosaicMotion({ motion: 'wave', poolSize: 12, tileCount: 3, update, random: () => 0 })
    vi.advanceTimersByTime(10)
    stop()
    vi.advanceTimersByTime(10_000)
    expect(update).toHaveBeenCalledTimes(1)
  })
})

describe('wave shapes and timings', () => {
  it('picks the first shape when nothing came before', () => {
    expect(pickWaveShape(null, () => 0)).toBe(WAVE_SHAPES[0])
  })

  it('never picks the shape of the wave before, for any random source', () => {
    for (const shape of WAVE_SHAPES) {
      for (const value of [0, 0.25, 0.5, 0.75, 0.999]) {
        expect(pickWaveShape(shape, () => value)).not.toBe(shape)
      }
    }
  })

  it('sweeps a side from its own edge, and a corner from its own corner', () => {
    expect(waveDistances('left', 12, () => 0)).toEqual([0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3])
    expect(waveDistances('right', 12, () => 0)[0]).toBe(3)
    expect(waveDistances('top', 12, () => 0)[11]).toBe(2)
    expect(waveDistances('bottom', 12, () => 0)[0]).toBe(2)
    expect(waveDistances('top-left', 12, () => 0)[0]).toBe(0)
    expect(waveDistances('top-right', 12, () => 0)[3]).toBe(0)
    expect(waveDistances('bottom-left', 12, () => 0)[8]).toBe(0)
    expect(waveDistances('bottom-right', 12, () => 0)[11]).toBe(0)
    expect(waveDistances('top-left', 12, () => 0)[11]).toBe(5)
  })

  it('ripples out from a random tile by steps across the grid', () => {
    expect(waveDistances('ripple', 12, () => 0)).toEqual([0, 1, 2, 3, 1, 2, 3, 4, 2, 3, 4, 5])
  })

  it('scatters every tile to a distinct place in the order', () => {
    const distances = waveDistances('scatter', 12, () => 0.37)
    expect([...distances].sort((a, b) => a - b)).toEqual(Array.from({ length: 12 }, (_, index) => index))
  })

  it('pauses for a random time between the minimum and the maximum', () => {
    expect(wavePauseMs(() => 0)).toBe(WAVE_PAUSE_MIN_MS)
    expect(wavePauseMs(() => 0.5)).toBe((WAVE_PAUSE_MIN_MS + WAVE_PAUSE_MAX_MS) / 2)
  })
})
