/**
 * @module ipfs/pacer
 * Spaces requests out so a run never sends more than a set number a minute.
 *
 * Each caller takes the next free slot synchronously, before it waits. Callers running at the same
 * time therefore get different slots, and none sends early.
 */

const MILLISECONDS_PER_MINUTE = 60_000

/** One slot per request. `turn` resolves when the caller may send. */
export type Pacer = {
  /** Resolves when the caller may send its next request. */
  turn: () => Promise<void>
}

/** Settings for {@link createPacer}. */
export type PacerOptions = {
  /** The most requests in a minute. Must be at least one. */
  requestsPerMinute: number
  /** Clock in milliseconds. Defaults to `Date.now`. */
  now?: () => number
  /** Waits this many milliseconds. Defaults to a timer. */
  sleep?: (milliseconds: number) => Promise<void>
}

const waitFor = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds))

/**
 * Builds a pacer for one run.
 *
 * @param options See {@link PacerOptions}.
 * @returns The pacer.
 */
export function createPacer(options: PacerOptions): Pacer {
  const { requestsPerMinute, now = Date.now, sleep = waitFor } = options
  const intervalMilliseconds = MILLISECONDS_PER_MINUTE / requestsPerMinute
  let nextSlotAt = 0
  return {
    turn: async () => {
      const slotAt = Math.max(now(), nextSlotAt)
      nextSlotAt = slotAt + intervalMilliseconds
      const waitMilliseconds = slotAt - now()
      if (waitMilliseconds > 0) await sleep(waitMilliseconds)
    },
  }
}
