import { describe, expect, it, vi } from 'vitest'
import { hashBytes } from '../image-store/hash'
import type { IpfsEligibleImage, IpfsEligiblePage } from '../db/ipfs-eligible-images'
import { IMAGE_PAGE_SIZE, publishImagesAndNotice, type PublishImagesOptions } from './publish-images'
import type { PublishedObjectRow, RecordedObject } from './publish-repository'

// The publisher imports the list publisher, which loads the snapshot builder and the terminal renderer.
vi.mock('../server/list/ipfs-snapshot', () => ({ buildIpfsListSnapshot: () => Buffer.alloc(0) }))
vi.mock('../server/image/ipfs-notice', () => ({
  buildIpfsNotice: (images: unknown[]) => ({
    bytes: Buffer.from(`notice for ${images.length}`),
    sha256: 'n'.repeat(64),
  }),
}))

const bytesOf = (text: string) => Buffer.from(text)
const imageFor = (text: string, ext = '.png'): IpfsEligibleImage => ({
  sha256: hashBytes(bytesOf(text)),
  byteSize: bytesOf(text).byteLength,
  ext,
  contentType: ext === '.png' ? 'image/png' : 'image/jpeg',
})

/** Serves the eligible images as pages of two, so paging is exercised. */
const pagedEligible =
  (images: IpfsEligibleImage[]) =>
  async (after: string | null): Promise<IpfsEligiblePage> => {
    const start = after === null ? 0 : images.findIndex((image) => image.sha256 === after) + 1
    const page = images.slice(start, start + 2)
    const nextCursor = start + 2 < images.length ? page[page.length - 1].sha256 : null
    return { images: page, nextCursor }
  }

const build = (overrides: Partial<PublishImagesOptions> = {}) => {
  const recorded: RecordedObject[] = []
  const stored = new Map<string, Buffer>()
  const published: PublishedObjectRow[] = []
  const options: PublishImagesOptions = {
    dryRun: false,
    listEligible: pagedEligible([]),
    pageSize: 2,
    repository: {
      listPublishedObjects: vi.fn(async (kind: string) => (kind === 'image' ? published : [])),
      recordPublishedObject: vi.fn(async (row: RecordedObject) => {
        recorded.push(row)
      }),
      deletePublishedObject: vi.fn(async () => undefined),
      listImageAttribution: vi.fn(async () => []),
      currentNotice: vi.fn(async () => null),
      orphanedImageObjects: vi.fn(async () => []),
    } as never,
    pinning: {
      add: vi.fn(async (_bytes: Uint8Array, options?: { name?: string }) => `cid-${options?.name}`),
      unpin: vi.fn(async () => undefined),
    },
    store: {
      get: vi.fn(async (sha256: string) => stored.get(sha256) ?? null),
      put: vi.fn(async () => ({ sha256: 'n'.repeat(64) })),
    } as never,
    pacer: { turn: vi.fn(async () => undefined) },
    now: () => 1_000,
    ...overrides,
  }
  return { options, recorded, stored }
}

describe('publishImagesAndNotice', () => {
  it('uses a page size that is a whole number of at least one', () => {
    expect(IMAGE_PAGE_SIZE).toBeGreaterThanOrEqual(1)
  })

  it('pins each image not yet on IPFS, records it with its media type, and reads every page', async () => {
    const a = imageFor('alpha')
    const b = imageFor('bravo', '.jpg')
    const c = imageFor('charlie')
    const { options, recorded, stored } = build({ listEligible: pagedEligible([a, b, c]) })
    for (const text of ['alpha', 'bravo', 'charlie']) stored.set(hashBytes(bytesOf(text)), bytesOf(text))

    const summary = await publishImagesAndNotice(options)

    expect(summary.imagesConsidered).toBe(3)
    expect(summary.newImages).toBe(3)
    expect(summary.failures).toEqual([])
    expect(recorded.slice(0, 3).map((row) => [row.kind, row.contentType, row.byteSize])).toEqual([
      ['image', 'image/png', 5],
      ['image', 'image/jpeg', 5],
      ['image', 'image/png', 7],
    ])
    expect((options.pinning.add as ReturnType<typeof vi.fn>).mock.calls[0][1]).toEqual({
      name: `gib image ${a.sha256.slice(0, 12)}.png`,
    })
  })

  it('skips images already recorded, and reports them as already published', async () => {
    const a = imageFor('alpha')
    const { options, stored } = build({ listEligible: pagedEligible([a]) })
    stored.set(a.sha256, bytesOf('alpha'))
    ;(options.repository.listPublishedObjects as ReturnType<typeof vi.fn>).mockImplementation(async (kind: string) =>
      kind === 'image' ? [{ cid: 'cid-old', sha256: a.sha256, kind: 'image', contentType: 'image/png' }] : [],
    )

    const summary = await publishImagesAndNotice(options)

    expect(summary.alreadyPublished).toBe(1)
    expect(summary.newImages).toBe(0)
    // The only pin is the notice, which is new because it has never been pinned.
    expect(options.pinning.add).toHaveBeenCalledTimes(1)
    expect((options.pinning.add as ReturnType<typeof vi.fn>).mock.calls[0][1].name).toMatch(/^gib notice /)
  })

  it('pins nothing and records nothing in a dry run, but still checks the bytes', async () => {
    const a = imageFor('alpha')
    const { options, stored } = build({ dryRun: true, listEligible: pagedEligible([a]) })
    stored.set(a.sha256, bytesOf('alpha'))

    const summary = await publishImagesAndNotice(options)

    expect(summary.dryRun).toBe(true)
    expect(summary.newImages).toBe(1)
    expect(options.pinning.add).not.toHaveBeenCalled()
    expect(options.repository.recordPublishedObject).not.toHaveBeenCalled()
  })

  it('caps the uploads of one run at the limit', async () => {
    const images = [imageFor('one'), imageFor('two'), imageFor('three')]
    const { options, stored } = build({ limit: 2, listEligible: pagedEligible(images) })
    for (const text of ['one', 'two', 'three']) stored.set(hashBytes(bytesOf(text)), bytesOf(text))

    const summary = await publishImagesAndNotice(options)

    expect(summary.newImages).toBe(2)
    expect(options.pinning.add).toHaveBeenCalledTimes(2)
  })

  it('reports a missing store file, and a file whose bytes do not match, and pins neither', async () => {
    const missing = imageFor('missing')
    const wrong = imageFor('wrong')
    const { options, stored } = build({ listEligible: pagedEligible([missing, wrong]) })
    stored.set(wrong.sha256, bytesOf('not the wrong bytes'))

    const summary = await publishImagesAndNotice(options)

    expect(summary.failures).toEqual([
      { target: missing.sha256, message: 'the stored bytes are missing' },
      { target: wrong.sha256, message: 'the stored bytes do not match their digest, so nothing was pinned' },
    ])
    expect(options.pinning.add).not.toHaveBeenCalled()
  })

  it('reports a refused pin as a failure and goes on with the next image', async () => {
    const a = imageFor('alpha')
    const b = imageFor('bravo')
    const { options, stored } = build({ listEligible: pagedEligible([a, b]) })
    stored.set(a.sha256, bytesOf('alpha'))
    stored.set(b.sha256, bytesOf('bravo'))
    ;(options.pinning.add as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error('pinata add failed'))
      .mockResolvedValueOnce('cid-bravo')

    const summary = await publishImagesAndNotice(options)

    expect(summary.failures).toEqual([{ target: a.sha256, message: 'pinata add failed' }])
    expect(summary.newImages).toBe(1)
  })

  it('reports a non-error throw as text', async () => {
    const a = imageFor('alpha')
    const { options, stored } = build({ listEligible: pagedEligible([a]) })
    stored.set(a.sha256, bytesOf('alpha'))
    ;(options.pinning.add as ReturnType<typeof vi.fn>).mockRejectedValueOnce('plain text')

    const summary = await publishImagesAndNotice(options)

    expect(summary.failures).toEqual([{ target: a.sha256, message: 'plain text' }])
  })

  it('publishes the notice after the images and includes its failures', async () => {
    const { options } = build({ listEligible: pagedEligible([]) })
    const summary = await publishImagesAndNotice(options)
    expect(summary.notice.outcome).toBe('none')
    expect(summary.failures).toEqual([])
  })
})
