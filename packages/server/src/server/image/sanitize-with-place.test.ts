import { describe, expect, it, vi } from 'vitest'
import { sanitizeWithPlace, type SanitizerPlace, type SanitizerRunner } from './sanitizer-pool'

const runnerWith = (overrides: Partial<SanitizerRunner>): SanitizerRunner => ({
  reserve: () => ({ release: () => undefined }),
  run: async () => ({ status: 'sanitized', bytes: Buffer.from('clean') }),
  workers: () => 0,
  workersPeak: () => 0,
  workersStarted: () => 0,
  close: () => undefined,
  ...overrides,
})

describe('sanitizeWithPlace', () => {
  it('runs the job under a place and releases the place afterwards', async () => {
    const release = vi.fn()
    const run = vi.fn(async (_request: { bytes: Buffer; ext: string }, wanted: () => boolean) => {
      expect(wanted()).toBe(true)
      return { status: 'sanitized' as const, bytes: Buffer.from('clean') }
    })
    const result = await sanitizeWithPlace(runnerWith({ reserve: () => ({ release }), run }), {
      bytes: Buffer.from('raw'),
      ext: '.svg',
    })
    expect(result).toEqual({ status: 'sanitized', bytes: Buffer.from('clean') })
    expect(run).toHaveBeenCalledWith({ bytes: Buffer.from('raw'), ext: '.svg' }, expect.any(Function))
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('sheds the job at once, without running it, when no place is free', async () => {
    const run = vi.fn()
    const result = await sanitizeWithPlace(runnerWith({ reserve: (): SanitizerPlace | null => null, run }), {
      bytes: Buffer.from('raw'),
      ext: '.png',
    })
    expect(result.status).toBe('unavailable')
    expect(run).not.toHaveBeenCalled()
  })

  it('releases the place even when the job fails', async () => {
    const release = vi.fn()
    const run = vi.fn(async () => {
      throw new Error('boom')
    })
    await expect(
      sanitizeWithPlace(runnerWith({ reserve: () => ({ release }), run }), { bytes: Buffer.from('raw'), ext: '.png' }),
    ).rejects.toThrow('boom')
    expect(release).toHaveBeenCalledTimes(1)
  })
})
