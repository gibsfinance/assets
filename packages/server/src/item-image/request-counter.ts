/**
 * @module item-image/request-counter
 * Counts how many times each item was asked for inside a sliding window, in memory. It is the input to the hot
 * rule: an item whose count passes the threshold is stored. Bounded twice: each item keeps only the times the
 * threshold needs, and the least recently counted items go first when the map is full.
 */

/** Most items the counter tracks at once. The least recently counted go first. */
export const REQUEST_COUNTER_MAX_ITEMS = 100_000

/** Settings for {@link createRequestCounter}. */
export interface RequestCounterOptions {
  now: () => number
  /** How long a request is counted, in milliseconds. */
  windowMs: number
  /** Most request times kept per item. Set it to the threshold plus one, so "more than the threshold" is still known. */
  keepPerItem: number
  maxItems?: number
}

/** Counts requests per key. `record` returns the count inside the window, including this request. */
export interface RequestCounter {
  record: (key: string) => number
}

/**
 * Build a request counter.
 *
 * @param options See {@link RequestCounterOptions}.
 * @returns The counter.
 */
export function createRequestCounter({
  now,
  windowMs,
  keepPerItem,
  maxItems = REQUEST_COUNTER_MAX_ITEMS,
}: RequestCounterOptions): RequestCounter {
  const timesByKey = new Map<string, number[]>()
  return {
    record(key) {
      const time = now()
      const recent = (timesByKey.get(key) ?? []).filter((past) => past > time - windowMs)
      recent.push(time)
      const kept = recent.slice(-keepPerItem)
      // Delete before set, so the key moves to the end: the map's first key is always the least recently counted.
      timesByKey.delete(key)
      timesByKey.set(key, kept)
      while (timesByKey.size > maxItems) timesByKey.delete(timesByKey.keys().next().value as string)
      return kept.length
    },
  }
}
