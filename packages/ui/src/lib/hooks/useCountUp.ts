/**
 * @module hooks/useCountUp
 * Eases a number from the value last shown to a new one, so the balance counts up when a top-up is credited.
 */
import { useEffect, useRef, useState } from 'react'

/** How long a count takes from the old value to the new one, in milliseconds. */
export const COUNT_UP_MS = 600

/**
 * @param progress - How far the count has run, from 0 to 1.
 * @returns The eased share of the way, from 0 to 1: quick at first, then settling.
 */
export const easeOutCubic = (progress: number): number => 1 - (1 - progress) ** 3

/**
 * The value to show. The first value shows at once. A later value counts to it from the value last shown, unless
 * the person asks for reduced motion, which jumps to it.
 *
 * @param target - The value the count should reach.
 * @returns The value to show in this frame.
 */
export const useCountUp = (target: number): number => {
  const [shown, setShown] = useState(target)
  const lastShown = useRef(target)
  useEffect(() => {
    const from = lastShown.current
    if (from === target) return undefined
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      lastShown.current = target
      setShown(target)
      return undefined
    }
    const start = performance.now()
    let frame = 0
    const step = (now: number) => {
      const progress = Math.min(1, (now - start) / COUNT_UP_MS)
      const value = progress === 1 ? target : from + (target - from) * easeOutCubic(progress)
      lastShown.current = value
      setShown(value)
      if (progress < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [target])
  return shown
}
