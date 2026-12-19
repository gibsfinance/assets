import { describe, expect, it, vi } from 'vitest'
import {
  COLLECTION_OVERDUE_MARGIN_MS,
  collectionStatusOf,
  intervalSecondsFrom,
  isCollectionOverdue,
  recordCollectPass,
  type CollectPassRecord,
} from './pass-record'

const ENDED = new Date('2026-12-10T00:00:00.000Z')
const HOUR_MS = 60 * 60 * 1000
// A 30-minute pass: twice its duration equals the one-hour margin.
const STARTED = new Date(ENDED.getTime() - 30 * 60 * 1000)

const record: CollectPassRecord = {
  startedAt: new Date('2026-12-09T23:30:00.000Z'),
  endedAt: ENDED,
  intervalSeconds: 21600,
  failedProviders: ['omnibridge'],
  failureReasons: { omnibridge: 'rpc' as const },
  crashed: false,
  ipfs: { lists: 0, images: 'failed' },
}

describe('intervalSecondsFrom', () => {
  it('reads a whole number of at least one', () => {
    expect(intervalSecondsFrom('21600')).toBe(21600)
  })

  it('treats an unset, empty, zero, negative, fractional or non-numeric value as unset', () => {
    for (const value of [undefined, '', '0', '-5', '1.5', 'six hours']) {
      expect(intervalSecondsFrom(value)).toBeNull()
    }
  })
})

describe('isCollectionOverdue', () => {
  it('is null when no interval was recorded, because lateness cannot be judged', () => {
    expect(
      isCollectionOverdue({ startedAt: STARTED, endedAt: ENDED, intervalSeconds: null }, new Date(ENDED.getTime() * 2)),
    ).toBeNull()
  })

  it('is false until the interval plus the margin has passed since the pass ended', () => {
    const limit = ENDED.getTime() + 21600 * 1000 + COLLECTION_OVERDUE_MARGIN_MS
    expect(isCollectionOverdue({ startedAt: STARTED, endedAt: ENDED, intervalSeconds: 21600 }, new Date(limit))).toBe(
      false,
    )
  })

  it('is true once a moment past the interval plus the margin has passed', () => {
    const limit = ENDED.getTime() + 21600 * 1000 + COLLECTION_OVERDUE_MARGIN_MS
    expect(
      isCollectionOverdue({ startedAt: STARTED, endedAt: ENDED, intervalSeconds: 21600 }, new Date(limit + 1)),
    ).toBe(true)
  })

  it('allows twice the last pass duration when that is longer than the margin', () => {
    const fiftyMinutes = 50 * 60 * 1000
    const pass = { startedAt: new Date(ENDED.getTime() - fiftyMinutes), endedAt: ENDED, intervalSeconds: 21600 }
    const limit = ENDED.getTime() + 21600 * 1000 + 2 * fiftyMinutes
    expect(isCollectionOverdue(pass, new Date(limit))).toBe(false)
    expect(isCollectionOverdue(pass, new Date(limit + 1))).toBe(true)
  })

  it('uses the margin of one hour', () => {
    expect(COLLECTION_OVERDUE_MARGIN_MS).toBe(HOUR_MS)
  })
})

describe('collectionStatusOf', () => {
  it('carries the pass fields and whether it is overdue', () => {
    const late = new Date(ENDED.getTime() + 21600 * 1000 + COLLECTION_OVERDUE_MARGIN_MS + 1)
    expect(collectionStatusOf(record, late)).toEqual({
      startedAt: record.startedAt,
      endedAt: ENDED,
      intervalSeconds: 21600,
      overdue: true,
      crashed: false,
      failedProviders: ['omnibridge'],
      failureReasons: { omnibridge: 'rpc' as const },
      ipfs: { lists: 0, images: 'failed' },
    })
  })
})

describe('recordCollectPass', () => {
  it('writes the record once', async () => {
    const write = vi.fn(async () => undefined)
    const log = vi.fn()
    await recordCollectPass(record, { write, log })
    expect(write).toHaveBeenCalledWith(record)
    expect(log).not.toHaveBeenCalled()
  })

  it('logs one line and returns when the write throws, so the pass is not failed', async () => {
    const log = vi.fn()
    await expect(
      recordCollectPass(record, {
        write: async () => {
          throw new Error('relation "collect_pass" does not exist')
        },
        log,
      }),
    ).resolves.toBeUndefined()
    expect(log).toHaveBeenCalledWith(
      'collection pass not recorded, the pass is unaffected: relation "collect_pass" does not exist',
    )
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('logs a write failure that is not an error object', async () => {
    const log = vi.fn()
    await recordCollectPass(record, {
      write: async () => {
        throw 'plain text'
      },
      log,
    })
    expect(log).toHaveBeenCalledWith('collection pass not recorded, the pass is unaffected: plain text')
  })
})
