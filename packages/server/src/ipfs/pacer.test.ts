import { describe, expect, it, vi } from 'vitest'
import { createPacer } from './pacer'

/** A clock that only moves when the fake sleep is called, so the timing is exact. */
const fakeClock = () => {
  let current = 1_000
  const sleeps: number[] = []
  return {
    now: () => current,
    sleep: async (milliseconds: number) => {
      sleeps.push(milliseconds)
      current += milliseconds
    },
    sleeps,
  }
}

describe('createPacer', () => {
  it('lets the first caller go at once, then spaces later callers evenly', async () => {
    const clock = fakeClock()
    const pacer = createPacer({ requestsPerMinute: 60, now: clock.now, sleep: clock.sleep })
    await pacer.turn()
    await pacer.turn()
    await pacer.turn()
    expect(clock.sleeps).toEqual([1000, 1000])
  })

  it('does not wait after a long gap, because the slot is already past', async () => {
    const clock = fakeClock()
    const pacer = createPacer({ requestsPerMinute: 60, now: clock.now, sleep: clock.sleep })
    await pacer.turn()
    clock.now()
    await new Promise<void>((resolve) => {
      clock.sleep(5_000).then(resolve)
    })
    await pacer.turn()
    expect(clock.sleeps).toEqual([5000])
  })

  it('gives concurrent callers different slots', async () => {
    const clock = fakeClock()
    const pacer = createPacer({ requestsPerMinute: 120, now: clock.now, sleep: clock.sleep })
    await Promise.all([pacer.turn(), pacer.turn(), pacer.turn()])
    expect(clock.sleeps).toEqual([500, 500])
  })
})

describe('createPacer on the real clock', () => {
  it('waits on a timer and reads the system clock when neither is given', async () => {
    vi.useFakeTimers()
    try {
      const pacer = createPacer({ requestsPerMinute: 60 })
      await pacer.turn()
      let secondSent = false
      const second = pacer.turn().then(() => {
        secondSent = true
      })
      await vi.advanceTimersByTimeAsync(999)
      expect(secondSent).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await second
      expect(secondSent).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})
