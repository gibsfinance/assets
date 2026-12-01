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

const build = (published: Record<string, PublishedObjectRow[]>, overrides: Partial<PublishNoticeOptions> = {}) => {
  const options: PublishNoticeOptions = {
    dryRun: false,
    repository: {
      listPublishedObjects: vi.fn(async (kind: string) => published[kind] ?? []),
      recordPublishedObject: vi.fn(async () => undefined),
      deletePublishedObject: vi.fn(async () => undefined),
      listImageAttribution: vi.fn(async () => []),
    } as never,
    pinning: { add: vi.fn(async () => 'cid-notice'), unpin: vi.fn(async () => undefined) },
    store: { put: vi.fn(async () => ({ sha256: NOTICE_SHA })) } as never,
    pacer: { turn: vi.fn(async () => undefined) },
    now: () => 5,
    ...overrides,
  }
  return options
}

describe('publishNotice', () => {
  it('does nothing when no image is published', async () => {
    const options = build({})
    expect(await publishNotice(options)).toEqual({
      outcome: 'none',
      cid: null,
      sha256: null,
      releasedPrevious: 0,
      failures: [],
    })
    expect(options.pinning.add).not.toHaveBeenCalled()
  })

  it('pins a new notice, stores it, records it, and releases the previous notice', async () => {
    const options = build({
      image: [row('cid-a', 'a'.repeat(64), 'image')],
      notice: [row('cid-old', OLD_SHA, 'notice')],
    })

    const summary = await publishNotice(options)

    expect(summary).toEqual({
      outcome: 'published',
      cid: 'cid-notice',
      sha256: NOTICE_SHA,
      releasedPrevious: 1,
      failures: [],
    })
    expect(options.pinning.add).toHaveBeenCalledWith(Buffer.from('the notice'), {
      name: `gib notice ${NOTICE_SHA.slice(0, 12)}.txt`,
    })
    expect(options.repository.recordPublishedObject).toHaveBeenCalledWith({
      cid: 'cid-notice',
      sha256: NOTICE_SHA,
      kind: 'notice',
      byteSize: 10,
      contentType: 'text/plain; charset=utf-8',
      publishedAtMs: 5,
    })
    expect(options.pinning.unpin).toHaveBeenCalledWith('cid-old')
    expect(options.repository.deletePublishedObject).toHaveBeenCalledWith('cid-old')
  })

  it('keeps the current notice when its bytes are unchanged, and releases any stale one', async () => {
    const options = build({
      image: [row('cid-a', 'a'.repeat(64), 'image')],
      notice: [row('cid-same', NOTICE_SHA, 'notice'), row('cid-stale', OLD_SHA, 'notice')],
    })

    const summary = await publishNotice(options)

    expect(summary).toMatchObject({ outcome: 'unchanged', cid: 'cid-same', releasedPrevious: 1 })
    expect(options.pinning.add).not.toHaveBeenCalled()
    expect(options.pinning.unpin).toHaveBeenCalledWith('cid-stale')
  })

  it('reports what a real run would do in a dry run, and changes nothing', async () => {
    const fresh = build(
      { image: [row('cid-a', 'a'.repeat(64), 'image')], notice: [row('cid-old', OLD_SHA, 'notice')] },
      { dryRun: true },
    )
    expect(await publishNotice(fresh)).toEqual({
      outcome: 'would-publish',
      cid: null,
      sha256: NOTICE_SHA,
      releasedPrevious: 1,
      failures: [],
    })
    expect(fresh.pinning.add).not.toHaveBeenCalled()

    const same = build(
      { image: [row('cid-a', 'a'.repeat(64), 'image')], notice: [row('cid-same', NOTICE_SHA, 'notice')] },
      { dryRun: true },
    )
    expect(await publishNotice(same)).toMatchObject({ outcome: 'unchanged', cid: 'cid-same', releasedPrevious: 0 })
  })

  it('reports a failed pin, pins nothing else, and releases nothing', async () => {
    const options = build({
      image: [row('cid-a', 'a'.repeat(64), 'image')],
      notice: [row('cid-old', OLD_SHA, 'notice')],
    })
    ;(options.pinning.add as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('pinata is down'))

    const summary = await publishNotice(options)

    expect(summary.outcome).toBe('failed')
    expect(summary.failures).toEqual([{ target: 'notice', message: 'pinata is down' }])
    expect(options.pinning.unpin).not.toHaveBeenCalled()
  })

  it('keeps a previous notice row whose unpin is refused, and says so', async () => {
    const options = build({
      image: [row('cid-a', 'a'.repeat(64), 'image')],
      notice: [row('cid-old', OLD_SHA, 'notice')],
    })
    ;(options.pinning.unpin as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('this key may not unpin'))

    const summary = await publishNotice(options)

    expect(summary).toMatchObject({ outcome: 'published', releasedPrevious: 0 })
    expect(summary.failures).toEqual([{ target: 'cid-old', message: 'previous notice kept: this key may not unpin' }])
    expect(options.repository.deletePublishedObject).not.toHaveBeenCalled()
  })

  it('reports a non-error throw as text', async () => {
    const options = build({ image: [row('cid-a', 'a'.repeat(64), 'image')] })
    ;(options.pinning.add as ReturnType<typeof vi.fn>).mockRejectedValueOnce('plain text')
    expect((await publishNotice(options)).failures).toEqual([{ target: 'notice', message: 'plain text' }])
  })
})
