/**
 * @module utils/load-pictures
 * Checks a list of pictures a few at a time and reports the ones that load, early enough to fill a grid.
 */

/**
 * Pictures checked at once. gib.show runs at most two item fetches at a time for one visitor and makes the rest wait,
 * so asking for more at once only lengthens the wait for every picture.
 */
export const PICTURES_AT_ONCE = 2

/**
 * Checks `sources` in order, `PICTURES_AT_ONCE` at a time. Calls `report` with the pictures that loaded, in their
 * order, once `enough` of them have loaded, and again when every check has ended (only if the list grew). A grid can
 * start as soon as it is full instead of waiting for the slowest picture.
 *
 * @param options.sources - The candidate picture addresses.
 * @param options.check - Resolves true when a picture loads.
 * @param options.enough - How many loaded pictures fill the grid.
 * @param options.report - Receives the loaded pictures.
 * @param options.isCancelled - True once the caller no longer wants reports.
 */
export async function loadPictures({
  sources,
  check,
  enough,
  report,
  isCancelled,
}: {
  sources: readonly string[]
  check: (source: string) => Promise<boolean>
  enough: number
  report: (loaded: readonly string[]) => void
  isCancelled: () => boolean
}): Promise<void> {
  const results: (boolean | undefined)[] = sources.map(() => undefined)
  const loadedInOrder = () => sources.filter((_, index) => results[index] === true)
  let reportedCount = 0
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < sources.length) {
      const index = next
      next += 1
      results[index] = await check(sources[index])
      if (isCancelled() || reportedCount > 0) continue
      const loaded = loadedInOrder()
      if (loaded.length < enough) continue
      reportedCount = loaded.length
      report(loaded)
    }
  }
  await Promise.all(Array.from({ length: Math.min(PICTURES_AT_ONCE, sources.length) }, worker))
  const loaded = loadedInOrder()
  if (isCancelled() || loaded.length === reportedCount) return
  report(loaded)
}
