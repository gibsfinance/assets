/**
 * Tests for GET /stats/collection: the latest collection pass, and a 404 before any pass is recorded.
 *
 * Why these matter: the endpoint is how an operator and an acceptance test see a failed or overdue pass.
 * It must never carry error text, and it must never be cached.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import express from 'express'
import request from 'supertest'

vi.mock('../../db', () => ({ getTokenCountsByChain: vi.fn(async () => []) }))

const latestCollectPass = vi.fn()
vi.mock('../../db/collect-pass', () => ({ latestCollectPass: () => latestCollectPass() }))

import { router } from './index'

const app = express()
app.use('/stats', router)

const ENDED = new Date('2026-12-10T00:00:00.000Z')

beforeEach(() => {
  latestCollectPass.mockReset()
})

describe('GET /stats/collection', () => {
  it('answers 404 with no-store before any pass has been recorded', async () => {
    latestCollectPass.mockResolvedValueOnce(null)
    const res = await request(app).get('/stats/collection')
    expect(res.status).toBe(404)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.body).toEqual({ message: 'No collection pass has been recorded yet.' })
  })

  it('serves the latest pass with no-store and whether it is overdue', async () => {
    latestCollectPass.mockResolvedValueOnce({
      startedAt: new Date('2026-12-09T23:30:00.000Z'),
      endedAt: ENDED,
      intervalSeconds: 21600,
      failedProviders: ['omnibridge'],
      failureReasons: { omnibridge: 'rpc' as const },
      crashed: false,
      ipfs: { lists: 0, images: 'failed' },
    })
    const res = await request(app).get('/stats/collection')
    expect(res.status).toBe(200)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.body).toEqual({
      startedAt: '2026-12-09T23:30:00.000Z',
      endedAt: '2026-12-10T00:00:00.000Z',
      intervalSeconds: 21600,
      overdue: expect.any(Boolean),
      crashed: false,
      failedProviders: ['omnibridge'],
      failureReasons: { omnibridge: 'rpc' as const },
      ipfs: { lists: 0, images: 'failed' },
    })
  })

  it('reports overdue as null when the pass recorded no interval', async () => {
    latestCollectPass.mockResolvedValueOnce({
      startedAt: ENDED,
      endedAt: ENDED,
      intervalSeconds: null,
      failedProviders: [],
      failureReasons: {},
      crashed: true,
      ipfs: { lists: null, images: null },
    })
    const res = await request(app).get('/stats/collection')
    expect(res.body).toMatchObject({ intervalSeconds: null, overdue: null, crashed: true })
  })

  it('does not expose error text, URLs or stack lines, even when a database error carries them', async () => {
    latestCollectPass.mockRejectedValueOnce(new Error('connect https://rpc.example/key-abc123 failed'))
    const res = await request(app).get('/stats/collection')
    expect(res.status).toBe(500)
    expect(JSON.stringify(res.body)).not.toContain('key-abc123')
  })
})
