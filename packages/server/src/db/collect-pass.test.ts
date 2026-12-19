import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDrizzleHarness, sqlParams } from './__testing__/drizzle-harness'

const harness = createDrizzleHarness()
vi.mock('./drizzle', () => ({ getDrizzle: () => harness.db }))

import { insertCollectPass, latestCollectPass } from './collect-pass'

beforeEach(() => {
  harness.reset()
})

const record = {
  startedAt: new Date('2026-12-09T23:30:00.000Z'),
  endedAt: new Date('2026-12-10T00:00:00.000Z'),
  intervalSeconds: 21600,
  failedProviders: ['omnibridge'],
  failureReasons: { omnibridge: 'rpc' as const },
  crashed: false,
  ipfs: { lists: null, images: 0 as const },
}

describe('insertCollectPass', () => {
  it('inserts one row into collect_pass with the record', async () => {
    harness.queueResult([])
    await insertCollectPass(record)
    const [query] = harness.queries
    expect(query.root).toBe('insert')
    expect(query.steps.find((step) => step.method === 'values')?.args[0]).toEqual(record)
  })
})

describe('latestCollectPass', () => {
  it('reads the newest pass by its end time', async () => {
    harness.queueResult([record])
    await latestCollectPass()
    const [query] = harness.queries
    expect(query.steps.map((step) => step.method)).toEqual(['select', 'from', 'orderBy', 'limit'])
    expect(sqlParams(query.steps[2].args[0])).toEqual([])
  })

  it('returns the row when one exists', async () => {
    harness.queueResult([record])
    await expect(latestCollectPass()).resolves.toEqual(record)
  })

  it('returns null when no pass has been recorded', async () => {
    harness.queueResult([])
    await expect(latestCollectPass()).resolves.toBeNull()
  })
})
