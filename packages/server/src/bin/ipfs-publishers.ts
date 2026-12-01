/**
 * The real publish steps: the Pinata client, the image store, the database and the clock, wired
 * together. `bin/ipfs.ts` runs them from the command line, and `bin/collect.ts` runs them after a
 * collection pass. The logic lives in `ipfs/`; this file is only the wiring.
 */
import { createPinningClient, type PinningClient } from '../image-store/ipfs'
import { getImageStore } from '../image-store'
import { listIpfsEligibleImages } from '../db/ipfs-eligible-images'
import { createPacer } from '../ipfs/pacer'
import { publishListSnapshots } from '../ipfs/publish-lists'
import { publishImagesAndNotice, IMAGE_PAGE_SIZE } from '../ipfs/publish-images'
import { unpinOrphanedImages } from '../ipfs/unpin-orphans'
import { createPublishRepository } from '../ipfs/publish-repository'
import type { PublishRun, PublishImagesRun, UnpinOrphansRun } from '../ipfs/publish-command'
import { requirePinataToken, type IpfsSettings } from '../ipfs/settings'
import { getDrizzle } from '../db/drizzle'
import { createPostgresPublishingLockProvider, type PublishingLockClient } from '../ipfs/publish-lock-postgres'

/**
 * The publishing lock. Every run that is not a dry run takes it on a connection of its own from the
 * database pool, so two runs against one database never publish at once. See `ipfs/publish-lock.ts`.
 */
export const publishingLock = createPostgresPublishingLockProvider({
  connect: () =>
    (getDrizzle() as unknown as { $client: { connect(): Promise<PublishingLockClient> } }).$client.connect(),
})

/** The Pinata client for one run. A dry run carries no token, because it sends nothing. */
const pinningFor = (settings: IpfsSettings, dryRun: boolean): PinningClient =>
  createPinningClient({
    flavor: 'pinata',
    apiUrl: settings.pinataApiUrl,
    token: dryRun ? undefined : requirePinataToken(settings),
  })

/** Runs publish-lists with the real Pinata client, store, database and clock. */
export const publishListsWithSettings = async ({ settings, dryRun, concurrency, providerKey, listKey }: PublishRun) =>
  publishListSnapshots({
    dryRun,
    concurrency,
    providerKey,
    listKey,
    logoBaseUrl: settings.publicBaseUrl,
    repository: createPublishRepository(),
    pinning: pinningFor(settings, dryRun),
    store: { put: (bytes) => getImageStore().put(bytes) },
    pacer: createPacer({ requestsPerMinute: settings.requestsPerMinute }),
    now: Date.now,
  })

/** Runs publish-images, then the notice, with the real Pinata client, store, database and clock. */
export const publishImagesWithSettings = async ({ settings, dryRun, limit }: PublishImagesRun) =>
  publishImagesAndNotice({
    dryRun,
    limit,
    listEligible: (after, pageSize) => listIpfsEligibleImages({ after, pageSize }),
    pageSize: IMAGE_PAGE_SIZE,
    repository: createPublishRepository(),
    pinning: pinningFor(settings, dryRun),
    store: getImageStore(),
    pacer: createPacer({ requestsPerMinute: settings.requestsPerMinute }),
    now: Date.now,
  })

/** Runs unpin-orphans with the real Pinata client, database and clock. */
export const unpinOrphansWithSettings = async ({ settings, dryRun }: UnpinOrphansRun) =>
  unpinOrphanedImages({
    dryRun,
    repository: createPublishRepository(),
    pinning: pinningFor(settings, dryRun),
    pacer: createPacer({ requestsPerMinute: settings.requestsPerMinute }),
  })
