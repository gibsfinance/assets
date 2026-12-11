import { describe, expect, it, vi } from 'vitest'
import { publishNotice, type PublishNoticeOptions } from './publish-notice'
import type { PublishedObjectRow } from './publish-repository'

const NOTICE_SHA = 'n'.repeat(64)
const OLD_SHA = 'o'.repeat(64)

vi.mock('../server/image/ipfs-notice', () => ({
  buildIpfsNotice: () => ({ bytes: Buffer.from('the notice'), sha256: 'n'.repeat(64) }),
}))

const row = (cid: string, sha256: string, kind: string): PublishedObjectRow => ({
  cid,
  sha256,
  kind,
  contentType: null,
})

/**
 * Builds the options with spies. The spies are kept apart, typed wider than the options, because the
 * publisher must not be able to reach `unpin` or `deletePublishedObject`; a test asserts they are never called.
 */
const build = (published: Record<string, PublishedObjectRow[]>, overrides: Partial<PublishNoticeOptions> = {}) => {
  const pinning = { add: vi.fn(async () => 'cid-notice'), unpin: vi.fn(async () => undefined) }
  const repository = {
    listPublishedObjects: vi.fn(async (kind: string) => published[kind] ?? []),
    recordPublishedObject: vi.fn(async () => undefined),
    deletePublishedObject: vi.fn(async () => undefined),
    listImageAttribution: vi.fn(async () => []),
  }
  const options: PublishNoticeOptions = {
    dryRun: false,
    repository: repository as never,
    pinning,
    store: { put: vi.fn(async () => ({ sha256: NOTICE_SHA })) } as never,
    pacer: { turn: vi.fn(async () => undefined) },
    now: () => 5,
    ...overrides,
  }
  return { options, pinning, repository }
}

describe('publishNotice', () => {
  it('does nothing when no image is published', async () => {
    const { options, pinning } = build({})
    expect(await publishNotice(options)).toEqual({
      outcome: 'none',
      cid: null,
      sha256: null,
      failures: [],
    })
    expect(pinning.add).not.toHaveBeenCalled()
  })

  it('pins a new notice, stores it, and records it', async () => {
    const { options, pinning, repository } = build({
      image: [row('cid-a', 'a'.repeat(64), 'image')],
      notice: [row('cid-old', OLD_SHA, 'notice')],
    })

    const summary = await publishNotice(options)

    expect(summary).toEqual({
      outcome: 'published',
      cid: 'cid-notice',
      sha256: NOTICE_SHA,
      failures: [],
    })
    expect(pinning.add).toHaveBeenCalledWith(Buffer.from('the notice'), {
      name: `gib notice ${NOTICE_SHA.slice(0, 12)}.txt`,
    })
    expect(repository.recordPublishedObject).toHaveBeenCalledWith({
      cid: 'cid-notice',
      sha256: NOTICE_SHA,
      kind: 'notice',
      byteSize: 10,
      contentType: 'text/plain; charset=utf-8',
      publishedAtMs: 5,
    })
  })

  it('never unpins or forgets an older notice when a new one is pinned', async () => {
    const { options, pinning, repository } = build({
      image: [row('cid-a', 'a'.repeat(64), 'image')],
      notice: [row('cid-old', OLD_SHA, 'notice'), row('cid-older', 'p'.repeat(64), 'notice')],
    })

    const summary = await publishNotice(options)

    expect(summary.outcome).toBe('published')
    expect(pinning.unpin).not.toHaveBeenCalled()
    expect(repository.deletePublishedObject).not.toHaveBeenCalled()
  })

  it('keeps the current notice when its bytes are unchanged, and pins nothing', async () => {
    const { options, pinning, repository } = build({
      image: [row('cid-a', 'a'.repeat(64), 'image')],
      notice: [row('cid-same', NOTICE_SHA, 'notice'), row('cid-stale', OLD_SHA, 'notice')],
    })

    const summary = await publishNotice(options)

    expect(summary).toMatchObject({ outcome: 'unchanged', cid: 'cid-same', failures: [] })
    expect(pinning.add).not.toHaveBeenCalled()
    expect(pinning.unpin).not.toHaveBeenCalled()
    expect(repository.deletePublishedObject).not.toHaveBeenCalled()
  })

  it('reports what a real run would do in a dry run, and changes nothing', async () => {
    const { options: fresh, pinning: freshPinning } = build(
      { image: [row('cid-a', 'a'.repeat(64), 'image')], notice: [row('cid-old', OLD_SHA, 'notice')] },
      { dryRun: true },
    )
    expect(await publishNotice(fresh)).toEqual({
      outcome: 'would-publish',
      cid: null,
      sha256: NOTICE_SHA,
      failures: [],
    })
    expect(freshPinning.add).not.toHaveBeenCalled()

    const { options: same } = build(
      { image: [row('cid-a', 'a'.repeat(64), 'image')], notice: [row('cid-same', NOTICE_SHA, 'notice')] },
      { dryRun: true },
    )
    expect(await publishNotice(same)).toMatchObject({ outcome: 'unchanged', cid: 'cid-same' })
  })

  it('reports a failed pin and pins nothing else', async () => {
    const { options, pinning } = build({
      image: [row('cid-a', 'a'.repeat(64), 'image')],
      notice: [row('cid-old', OLD_SHA, 'notice')],
    })
    ;(pinning.add as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('pinata is down'))

    const summary = await publishNotice(options)

    expect(summary.outcome).toBe('failed')
    expect(summary.failures).toEqual([{ target: 'notice', message: 'pinata is down' }])
    expect(pinning.unpin).not.toHaveBeenCalled()
  })

  it('reports a non-error throw as text', async () => {
    const { options, pinning } = build({ image: [row('cid-a', 'a'.repeat(64), 'image')] })
    ;(pinning.add as ReturnType<typeof vi.fn>).mockRejectedValueOnce('plain text')
    expect((await publishNotice(options)).failures).toEqual([{ target: 'notice', message: 'plain text' }])
  })
})
