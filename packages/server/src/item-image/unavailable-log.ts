/**
 * @module item-image/unavailable-log
 * Writes one line when an item picture cannot be read, so a 503 explains itself in the server log. A reason
 * is written at most once a window, so a burst of one failure does not flood the log.
 */

/** How long one reason stays quiet after it is written, in milliseconds. */
export const UNAVAILABLE_LOG_WINDOW_MS = 60_000

/** Settings for `createUnavailableLog`. */
export interface UnavailableLogOptions {
  now: () => number
  write: (line: string) => void
  windowMs?: number
}

/**
 * Build the reporter. Each distinct reason is written at most once per window.
 *
 * @param options.now The clock, in milliseconds.
 * @param options.write Writes one line.
 * @param options.windowMs How long a reason is quiet after it is written.
 * @returns A function that reports one reason.
 */
export function createUnavailableLog({
  now,
  write,
  windowMs = UNAVAILABLE_LOG_WINDOW_MS,
}: UnavailableLogOptions): (reason: string) => void {
  const lastWrittenAt = new Map<string, number>()
  return (reason) => {
    const time = now()
    const last = lastWrittenAt.get(reason)
    if (last !== undefined && time - last < windowMs) return
    lastWrittenAt.set(reason, time)
    write(`item picture unavailable: ${reason}`)
  }
}

/** The server's reporter: one line per reason a minute, to the console. */
export const reportUnavailable = createUnavailableLog({ now: Date.now, write: console.warn })
