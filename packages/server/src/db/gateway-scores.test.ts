import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDrizzleHarness, renderSql } from './__testing__/drizzle-harness'

const harness = createDrizzleHarness()
vi.mock('./drizzle', () => ({ getDrizzle: () => harness.db }))

import type { GatewayScores, GatewayStats } from '@gibs/utils/gateway-score'
import {
  gatewayScoreRowsOf,
  gatewayScoresFromRows,
  loadGatewayScores,
  persistGatewayScores,
  restoreGatewayScores,
  saveGatewayScores,
  statsFromRow,
} from './gateway-scores'

beforeEach(() => {
  harness.reset()
})

const ORIGIN = 'https://ipfs.filebase.io'
const PAUSED_UNTIL = new Date('2026-12-27T12:15:00.000Z')
const UPDATED_AT = new Date('2026-12-27T12:00:00.000Z')

const pausedStats: GatewayStats = {
  refusalsInRow: 3,
  pauseMs: 15 * 60 * 1000,
  pausedUntilMs: PAUSED_UNTIL.getTime(),
  reliability: 0.51,
  updatedAtMs: UPDATED_AT.getTime(),
  averageMs: 320,
  servedCount: 40,
  refusedCount: 9,
}

const pausedRow = {
  origin: ORIGIN,
  refusalsInRow: 3,
  pauseMs: 15 * 60 * 1000,
  pausedUntil: PAUSED_UNTIL,
  reliability: 0.51,
  averageMs: 320,
  servedCount: 40,
  refusedCount: 9,
  updatedAt: UPDATED_AT,
}

const freeRow = { ...pausedRow, origin: 'https://gateway.pinata.cloud', pausedUntil: null, averageMs: null }

describe('statsFromRow', () => {
  it('reads a paused row with its pause end as epoch milliseconds', () => {
    expect(statsFromRow(pausedRow)).toEqual(pausedStats)
  })

  it('reads a row with no pause as a pause time of 0', () => {
    expect(statsFromRow(freeRow)).toMatchObject({ pausedUntilMs: 0, averageMs: null })
  })
})

describe('gatewayScoresFromRows', () => {
  it('keys every row by its origin', () => {
    const scores = gatewayScoresFromRows([pausedRow, freeRow])
    expect(Object.keys(scores).sort()).toEqual([ORIGIN, freeRow.origin].sort())
    expect(scores[ORIGIN]).toEqual(pausedStats)
  })

  it('reads no rows as no scores', () => {
    expect(gatewayScoresFromRows([])).toEqual({})
  })
})

describe('gatewayScoreRowsOf', () => {
  it('writes a pause time as a date, and no pause as null', () => {
    const scores: GatewayScores = {
      [ORIGIN]: pausedStats,
      [freeRow.origin]: { ...pausedStats, pausedUntilMs: 0, pauseMs: 0, refusalsInRow: 0, averageMs: null },
    }
    const rows = gatewayScoreRowsOf(scores)
    expect(rows.find((row) => row.origin === ORIGIN)).toEqual(pausedRow)
    expect(rows.find((row) => row.origin === freeRow.origin)).toMatchObject({ pausedUntil: null, averageMs: null })
  })

  it('round-trips through the stored shape without losing a value', () => {
    const scores: GatewayScores = { [ORIGIN]: pausedStats }
    expect(
      gatewayScoresFromRows(
        gatewayScoreRowsOf(scores).map((row) => ({ ...row, pausedUntil: row.pausedUntil ?? null })),
      ),
    ).toEqual(scores)
  })
})

describe('loadGatewayScores', () => {
  it('reads every stored row as scores', async () => {
    harness.queueResult([pausedRow])
    expect(await loadGatewayScores()).toEqual({ [ORIGIN]: pausedStats })
    expect(harness.queries[0].root).toBe('select')
  })
})

describe('saveGatewayScores', () => {
  it('writes nothing when there are no scores', async () => {
    await saveGatewayScores({})
    expect(harness.queries).toHaveLength(0)
  })

  it('upserts one row per gateway, updating every stored column from the new row', async () => {
    harness.queueResult([])
    await saveGatewayScores({ [ORIGIN]: pausedStats })
    const [query] = harness.queries
    expect(query.root).toBe('insert')
    expect(query.steps.find((step) => step.method === 'values')?.args[0]).toEqual([pausedRow])
    const conflict = query.steps.find((step) => step.method === 'onConflictDoUpdate')?.args[0] as {
      set: Record<string, unknown>
    }
    expect(Object.keys(conflict.set).sort()).toEqual(
      [
        'averageMs',
        'pausedUntil',
        'pauseMs',
        'refusedCount',
        'refusalsInRow',
        'reliability',
        'servedCount',
        'updatedAt',
      ].sort(),
    )
    for (const value of Object.values(conflict.set)) expect(renderSql(value)).toMatch(/^"?excluded"?\./)
  })
})

describe('restoreGatewayScores', () => {
  it('fills the store with the stored scores', async () => {
    harness.queueResult([pausedRow])
    const replaced: GatewayScores[] = []
    await restoreGatewayScores({ replace: (scores) => replaced.push(scores) }, { log: vi.fn() })
    expect(replaced).toEqual([{ [ORIGIN]: pausedStats }])
  })

  it('logs and leaves the store alone when the load fails, so the pass still runs', async () => {
    harness.queueRejection(new Error('connection terminated unexpectedly'))
    const replace = vi.fn()
    const log = vi.fn()
    await restoreGatewayScores({ replace }, { log })
    expect(replace).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith(
      'gateway scores not loaded, this pass starts with none: connection terminated unexpectedly',
    )
  })

  it('logs a failure that is not an error object', async () => {
    harness.queueRejection('plain text failure')
    const log = vi.fn()
    await restoreGatewayScores({ replace: vi.fn() }, { log })
    expect(log).toHaveBeenCalledWith('gateway scores not loaded, this pass starts with none: plain text failure')
  })
})

describe('persistGatewayScores', () => {
  it('saves the store snapshot', async () => {
    harness.queueResult([])
    const log = vi.fn()
    await persistGatewayScores({ snapshot: () => ({ [ORIGIN]: pausedStats }) }, { log })
    expect(harness.queries[0].root).toBe('insert')
    expect(log).not.toHaveBeenCalled()
  })

  it('logs and carries on when the save fails', async () => {
    harness.queueRejection(new Error('disk full'))
    const log = vi.fn()
    await persistGatewayScores({ snapshot: () => ({ [ORIGIN]: pausedStats }) }, { log })
    expect(log).toHaveBeenCalledWith('gateway scores not saved, the pass is unaffected: disk full')
  })
})
