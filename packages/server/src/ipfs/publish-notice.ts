/**
 * @module ipfs/publish-notice
 * Keeps one NOTICE file pinned beside the published logos.
 *
 * The notice names the source and licence of every published image (`buildIpfsNotice`). When its
 * bytes change, the new notice is pinned and recorded. Older notices stay pinned: nothing is unpinned
 * here, because staging and production share one Pinata account. The newest notice is the one served.
 *
 * Every dependency comes in through {@link PublishNoticeOptions}. A dry run pins nothing.
 */
import type { PinningClient } from '../image-store/ipfs'
import type { BlobStore } from '../image-store/types'
import { buildIpfsNotice } from '../server/image/ipfs-notice'
import type { Pacer } from './pacer'
import { sanitizePinName } from './pin-name'
import type { PublishFailure } from './publish-lists'
import type { PublishDatabase } from './publish-repository'
import { IMAGE_KIND, NOTICE_CONTENT_TYPE, NOTICE_KIND } from './published-kinds'

/** What happened to the notice in one run. `none` means no image is published, so there is no notice. */
export type NoticeOutcome = 'none' | 'unchanged' | 'would-publish' | 'published' | 'failed'

/** The notice part of a publish run. */
export type NoticeSummary = {
  outcome: NoticeOutcome
  /** The pinned notice's CID, or null when none is pinned after this run. */
  cid: string | null
  /** The sha256 of the notice that should be pinned, or null when there are no published images. */
  sha256: string | null
  failures: PublishFailure[]
}

/** What the notice publisher reads and writes. */
export type NoticeRepository = Pick<
  PublishDatabase,
  'listPublishedObjects' | 'recordPublishedObject' | 'listImageAttribution'
>

/** Options for {@link publishNotice}. */
export type PublishNoticeOptions = {
  dryRun: boolean
  repository: NoticeRepository
  pinning: Pick<PinningClient, 'add'>
  store: Pick<BlobStore, 'put'>
  pacer: Pacer
  now: () => number
}

const NOTICE_TARGET = 'notice'

const emptyNotice = (outcome: NoticeOutcome, overrides: Partial<NoticeSummary> = {}): NoticeSummary => ({
  outcome,
  cid: null,
  sha256: null,
  failures: [],
  ...overrides,
})

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * Pins the notice for the images published so far, if its bytes are new.
 *
 * @param options See {@link PublishNoticeOptions}.
 * @returns The notice summary. Never throws: a failure is in `failures`.
 */
export async function publishNotice(options: PublishNoticeOptions): Promise<NoticeSummary> {
  const { repository, dryRun, pinning, store, pacer, now } = options
  const images = await repository.listPublishedObjects(IMAGE_KIND)
  const sha256s = [...new Set(images.map((row) => row.sha256))].sort()
  if (sha256s.length === 0) return emptyNotice('none')
  const notice = buildIpfsNotice(await repository.listImageAttribution(sha256s))
  const notices = await repository.listPublishedObjects(NOTICE_KIND)
  const current = notices.find((row) => row.sha256 === notice.sha256)
  if (dryRun) {
    return emptyNotice(current === undefined ? 'would-publish' : 'unchanged', {
      cid: current?.cid ?? null,
      sha256: notice.sha256,
    })
  }
  try {
    const cid =
      current?.cid ?? (await pinNotice(notice.bytes, notice.sha256, { pinning, store, pacer, repository, now }))
    return emptyNotice(current === undefined ? 'published' : 'unchanged', { cid, sha256: notice.sha256 })
  } catch (error) {
    return emptyNotice('failed', {
      sha256: notice.sha256,
      failures: [{ target: NOTICE_TARGET, message: errorMessage(error) }],
    })
  }
}

/** Pins the notice bytes, stores them so `/ipfs/:cid` can serve them, and records the row. */
const pinNotice = async (
  bytes: Buffer,
  sha256: string,
  options: Pick<PublishNoticeOptions, 'pinning' | 'store' | 'pacer' | 'repository' | 'now'>,
): Promise<string> => {
  await options.pacer.turn()
  const cid = await options.pinning.add(bytes, { name: sanitizePinName(`gib notice ${sha256.slice(0, 12)}.txt`) })
  await options.store.put(bytes)
  await options.repository.recordPublishedObject({
    cid,
    sha256,
    kind: NOTICE_KIND,
    byteSize: bytes.byteLength,
    contentType: NOTICE_CONTENT_TYPE,
    publishedAtMs: options.now(),
  })
  return cid
}
