/**
 * @module ipfs/publish-images
 * Pins the stored rasters that are not on IPFS yet, then keeps the notice current.
 *
 * For each publishable image (`db/ipfs-eligible-images.ts`) that has no `ipfs_published` row:
 *  1. read its bytes from the image store and hash them again; a mismatch is a failure, never pinned;
 *  2. pin the exact bytes (`pinFileToIPFS`, CIDv1) under a name that carries the digest prefix;
 *  3. record the CID with the kind `image` and the media type its extension names.
 * A run that stops halfway continues where it left off, because a recorded image is skipped.
 *
 * `limit` caps the uploads in one run. A dry run reads and hashes the same bytes and pins nothing.
 * Every dependency comes in through options, so a run can be rehearsed with fakes.
 */
import type { PinningClient } from '../image-store/ipfs'
import { hashBytes } from '../image-store/hash'
import type { BlobStore } from '../image-store/types'
import type { IpfsEligibleImage, IpfsEligiblePage } from '../db/ipfs-eligible-images'
import type { Pacer } from './pacer'
import { mapWithConcurrency, type PublishFailure } from './publish-lists'
import type { PublishDatabase } from './publish-repository'
import { publishNotice, type NoticeSummary } from './publish-notice'
import { IMAGE_KIND } from './published-kinds'
import { sanitizePinName } from './pin-name'

/** Eligible images read per page. Only metadata is paged; the bytes are read one image at a time. */
export const IMAGE_PAGE_SIZE = 500

/** What the image publisher reads and writes. */
export type ImageRepository = Pick<PublishDatabase, 'listPublishedObjects' | 'recordPublishedObject'>

/** Options for {@link publishImagesAndNotice}. */
export type PublishImagesOptions = {
  dryRun: boolean
  /** Most uploads in one run. Undefined means no limit. */
  limit?: number
  /** Reads one page of eligible images, from the cursor after the last one given. */
  listEligible: (after: string | null, pageSize: number) => Promise<IpfsEligiblePage>
  pageSize: number
  repository: ImageRepository & Parameters<typeof publishNotice>[0]['repository']
  pinning: Pick<PinningClient, 'add' | 'unpin'>
  store: Pick<BlobStore, 'get' | 'put'>
  pacer: Pacer
  now: () => number
}

/** What one image run did. In a dry run, `newImages` is what a real run would pin. */
export type PublishImagesSummary = {
  dryRun: boolean
  /** Stored files that may be published. */
  imagesConsidered: number
  /** Files already on IPFS, so nothing was sent. */
  alreadyPublished: number
  /** Images pinned by this run, or, in a dry run, that would be pinned. */
  newImages: number
  failures: PublishFailure[]
}

/** The combined summary of one run: the images, then the notice. */
export type ImagePublishSummary = PublishImagesSummary & {
  notice: NoticeSummary
  /** Every failure of both parts, in order. The command's exit code reads this. */
  failures: PublishFailure[]
}

type ImageOutcome = { kind: 'published' } | { kind: 'failed'; failure: PublishFailure }

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Reads every page of eligible images, in order. */
const collectEligible = async (
  listEligible: PublishImagesOptions['listEligible'],
  pageSize: number,
): Promise<IpfsEligibleImage[]> => {
  const images: IpfsEligibleImage[] = []
  let cursor: string | null = null
  for (;;) {
    const page = await listEligible(cursor, pageSize)
    images.push(...page.images)
    if (page.nextCursor === null) return images
    cursor = page.nextCursor
  }
}

/** Reads, checks and pins one image, then records it. Never throws: a failure is an outcome. */
const publishOneImage = async (
  image: IpfsEligibleImage,
  options: Pick<PublishImagesOptions, 'dryRun' | 'repository' | 'pinning' | 'store' | 'pacer' | 'now'>,
): Promise<ImageOutcome> => {
  const { dryRun, repository, pinning, store, pacer, now } = options
  try {
    const bytes = await store.get(image.sha256)
    if (bytes === null) return failure(image, 'the stored bytes are missing')
    if (hashBytes(bytes) !== image.sha256)
      return failure(image, 'the stored bytes do not match their digest, so nothing was pinned')
    if (dryRun) return { kind: 'published' }
    await pacer.turn()
    const cid = await pinning.add(bytes, {
      name: sanitizePinName(`gib image ${image.sha256.slice(0, 12)}${image.ext}`),
    })
    await repository.recordPublishedObject({
      cid,
      sha256: image.sha256,
      kind: IMAGE_KIND,
      byteSize: bytes.byteLength,
      contentType: image.contentType,
      publishedAtMs: now(),
    })
    return { kind: 'published' }
  } catch (error) {
    return failure(image, errorMessage(error))
  }
}

const failure = (image: IpfsEligibleImage, message: string): ImageOutcome => ({
  kind: 'failed',
  failure: { target: image.sha256, message },
})

/**
 * Pins each publishable image not yet on IPFS (up to `limit`), then publishes the notice.
 *
 * @param options See {@link PublishImagesOptions}.
 * @returns The combined summary. `failures` is empty when everything worked.
 */
export async function publishImagesAndNotice(options: PublishImagesOptions): Promise<ImagePublishSummary> {
  const { dryRun, limit, listEligible, pageSize, repository } = options
  const eligible = await collectEligible(listEligible, pageSize)
  const published = new Set((await repository.listPublishedObjects(IMAGE_KIND)).map((row) => row.sha256))
  const pending = eligible.filter((image) => !published.has(image.sha256))
  const batch = limit === undefined ? pending : pending.slice(0, limit)
  const outcomes = await mapWithConcurrency(batch, 1, (image) => publishOneImage(image, options))
  const notice = await publishNotice({
    dryRun,
    repository,
    pinning: options.pinning,
    store: options.store,
    pacer: options.pacer,
    now: options.now,
  })
  const imageFailures = outcomes.flatMap((outcome) => (outcome.kind === 'failed' ? [outcome.failure] : []))
  return {
    dryRun,
    imagesConsidered: eligible.length,
    alreadyPublished: eligible.length - pending.length,
    newImages: outcomes.filter((outcome) => outcome.kind === 'published').length,
    failures: [...imageFailures, ...notice.failures],
    notice,
  }
}
