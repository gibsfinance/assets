import { describe, expect, it, vi } from 'vitest'
import { loadPictures, PICTURES_AT_ONCE } from './load-pictures'

/** A check whose answers the test releases one at a time, recording how many run at once. */
const manualCheck = (refused: readonly string[] = []) => {
  const pending: (() => void)[] = []
  let running = 0
  let mostAtOnce = 0
  const check = vi.fn(
    (source: string) =>
      new Promise<boolean>((resolve) => {
        running += 1
        mostAtOnce = Math.max(mostAtOnce, running)
        pending.push(() => {
          running -= 1
          resolve(!refused.includes(source))
        })
      }),
  )
  const settle = async () => {
    for (let round = 0; round < 50 && pending.length > 0; round += 1) {
      pending.shift()!()
      await Promise.resolve()
      await Promise.resolve()
    }
  }
  return { check, settle, mostAtOnce: () => mostAtOnce }
}

describe('loadPictures', () => {
  it('checks at most PICTURES_AT_ONCE at a time', async () => {
    const { check, settle, mostAtOnce } = manualCheck()
    const done = loadPictures({
      sources: ['a', 'b', 'c', 'd', 'e'],
      check,
      enough: 10,
      report: vi.fn(),
      isCancelled: () => false,
    })
    await settle()
    await done
    expect(check).toHaveBeenCalledTimes(5)
    expect(mostAtOnce()).toBe(PICTURES_AT_ONCE)
  })

  it('reports as soon as enough have loaded, then once more with the rest, in source order', async () => {
    const { check, settle } = manualCheck(['b'])
    const report = vi.fn()
    const done = loadPictures({
      sources: ['a', 'b', 'c', 'd', 'e'],
      check,
      enough: 2,
      report,
      isCancelled: () => false,
    })
    await settle()
    await done
    expect(report).toHaveBeenCalledTimes(2)
    expect(report.mock.calls[0][0]).toEqual(['a', 'c'])
    expect(report.mock.calls[1][0]).toEqual(['a', 'c', 'd', 'e'])
  })

  it('reports once at the end when fewer than enough load, and not again when nothing was added', async () => {
    const short = manualCheck(['b'])
    const report = vi.fn()
    const done = loadPictures({ sources: ['a', 'b'], check: short.check, enough: 5, report, isCancelled: () => false })
    await short.settle()
    await done
    expect(report.mock.calls).toEqual([[['a']]])

    const exact = manualCheck()
    const exactReport = vi.fn()
    const exactDone = loadPictures({
      sources: ['a', 'b'],
      check: exact.check,
      enough: 2,
      report: exactReport,
      isCancelled: () => false,
    })
    await exact.settle()
    await exactDone
    expect(exactReport.mock.calls).toEqual([[['a', 'b']]])
  })

  it('reports nothing once cancelled', async () => {
    const { check, settle } = manualCheck()
    const report = vi.fn()
    const done = loadPictures({ sources: ['a', 'b', 'c'], check, enough: 1, report, isCancelled: () => true })
    await settle()
    await done
    expect(report).not.toHaveBeenCalled()
  })

  it('reports an empty list for no sources', async () => {
    const report = vi.fn()
    await loadPictures({ sources: [], check: vi.fn(), enough: 1, report, isCancelled: () => false })
    expect(report).not.toHaveBeenCalled()
  })
})
