import { describe, expect, it, vi } from 'vitest'
import { unpinOrphanedImages, type UnpinOrphansOptions } from './unpin-orphans'

const build = (orphans: { cid: string; sha256: string }[], overrides: Partial<UnpinOrphansOptions> = {}) => {
  const options: UnpinOrphansOptions = {
    dryRun: false,
    repository: {
      orphanedImageObjects: vi.fn(async () => orphans),
      deletePublishedObject: vi.fn(async () => undefined),
    } as never,
    pinning: { unpin: vi.fn(async () => undefined) },
    pacer: { turn: vi.fn(async () => undefined) },
    ...overrides,
  }
  return options
}

describe('unpinOrphanedImages', () => {
  it('counts the candidates in a dry run and changes nothing', async () => {
    const options = build([{ cid: 'cid-1', sha256: 'a'.repeat(64) }], { dryRun: true })
    expect(await unpinOrphanedImages(options)).toEqual({ dryRun: true, candidates: 1, unpinned: 0, failures: [] })
    expect(options.pinning.unpin).not.toHaveBeenCalled()
  })

  it('unpins each orphan, then forgets its row', async () => {
    const options = build([
      { cid: 'cid-1', sha256: 'a'.repeat(64) },
      { cid: 'cid-2', sha256: 'b'.repeat(64) },
    ])
    expect(await unpinOrphanedImages(options)).toEqual({ dryRun: false, candidates: 2, unpinned: 2, failures: [] })
    expect(options.repository.deletePublishedObject).toHaveBeenCalledWith('cid-1')
    expect(options.repository.deletePublishedObject).toHaveBeenCalledWith('cid-2')
  })

  it('keeps the row of an orphan whose unpin is refused, names the failure, and goes on', async () => {
    const options = build([
      { cid: 'cid-1', sha256: 'a'.repeat(64) },
      { cid: 'cid-2', sha256: 'b'.repeat(64) },
    ])
    ;(options.pinning.unpin as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error('pinata unpin refused for cid-1: this key may not unpin'))
      .mockResolvedValueOnce(undefined)

    const summary = await unpinOrphanedImages(options)

    expect(summary.unpinned).toBe(1)
    expect(summary.failures).toEqual([
      { target: 'cid-1', message: 'pinata unpin refused for cid-1: this key may not unpin' },
    ])
    expect(options.repository.deletePublishedObject).not.toHaveBeenCalledWith('cid-1')
    expect(options.repository.deletePublishedObject).toHaveBeenCalledWith('cid-2')
  })

  it('reports a non-error throw as text', async () => {
    const options = build([{ cid: 'cid-1', sha256: 'a'.repeat(64) }])
    ;(options.pinning.unpin as ReturnType<typeof vi.fn>).mockRejectedValueOnce('plain text')
    expect((await unpinOrphanedImages(options)).failures).toEqual([{ target: 'cid-1', message: 'plain text' }])
  })
})
