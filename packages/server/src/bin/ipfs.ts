/**
 * Operator command for IPFS publishing: `publish-lists`, `publish-images` and `unpin-orphans`.
 * See `ipfs/publish-command.ts` for the options and exit codes. This file only wires the real
 * dependencies to the process: the Pinata client, the image store, the database, and the clock.
 *
 *   node --import ./src/bin/register-hooks.ts ./src/bin/ipfs.ts publish-images [options]
 */
import { createPinningClient, type PinningClient } from '../image-store/ipfs'
import { getImageStore } from '../image-store'
import { closeDb } from '../db/drizzle'
import { listIpfsEligibleImages } from '../db/ipfs-eligible-images'
import { createPacer } from '../ipfs/pacer'
import { publishListSnapshots } from '../ipfs/publish-lists'
import { publishImagesAndNotice, IMAGE_PAGE_SIZE } from '../ipfs/publish-images'
import { unpinOrphanedImages } from '../ipfs/unpin-orphans'
import { createPublishRepository } from '../ipfs/publish-repository'
import { runIpfsCommand, type PublishRun, type PublishImagesRun, type UnpinOrphansRun } from '../ipfs/publish-command'
import { requirePinataToken, type IpfsSettings } from '../ipfs/settings'

/** The Pinata client for one run. A dry run carries no token, because it sends nothing. */
const pinningFor = (settings: IpfsSettings, dryRun: boolean): PinningClient =>
  createPinningClient({
    flavor: 'pinata',
    apiUrl: settings.pinataApiUrl,
    token: dryRun ? undefined : requirePinataToken(settings),
  })

/** Runs publish-lists with the real Pinata client, store, database and clock. */
const publish = async ({ settings, dryRun, concurrency, providerKey, listKey }: PublishRun) =>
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
const publishImages = async ({ settings, dryRun, limit }: PublishImagesRun) =>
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
const unpinOrphans = async ({ settings, dryRun }: UnpinOrphansRun) =>
  unpinOrphanedImages({
    dryRun,
    repository: createPublishRepository(),
    pinning: pinningFor(settings, dryRun),
    pacer: createPacer({ requestsPerMinute: settings.requestsPerMinute }),
  })

runIpfsCommand(process.argv.slice(2), {
  environment: process.env,
  output: { print: (text) => console.log(text), printError: (text) => console.error(text) },
  publish,
  publishImages,
  unpinOrphans,
})
  .then(async (exitCode) => {
    await closeDb()
    process.exitCode = exitCode
  })
  .catch(async (error: unknown) => {
    console.error(error)
    await closeDb().catch(() => undefined)
    process.exitCode = 1
  })
