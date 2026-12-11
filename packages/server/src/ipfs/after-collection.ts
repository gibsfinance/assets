/**
 * @module ipfs/after-collection
 * Publishes to IPFS at the end of a collection pass: the served token lists, then the stored images
 * and the notice.
 *
 * Publishing runs only when a Pinata token is configured. Without one the pass logs one line and moves
 * on. A publishing failure is logged and never thrown, so it can neither fail the pass nor stop the
 * collector. Each step runs even when the step before it failed.
 *
 * A pass that finds another publishing run holding the lock (see `ipfs/publish-lock.ts`) logs one line
 * and skips publishing. It never waits for the lock.
 *
 * The publishers and the lock come in as options, so the pass can be tested without a network or a
 * database.
 */
import type { ImagePublishSummary } from './publish-images'
import type { PublishListsSummary } from './publish-lists'
import { withPublishingLock, type PublishingLockProvider } from './publish-lock'
import { readIpfsSettings, type IpfsSettings, type IpfsSettingsEnvironment } from './settings'

/**
 * What one publish step left behind: `null` when it did not run (no token, or another run held the
 * lock), `'failed'` when it threw or could not start, else the number of failures it reported.
 */
export type IpfsStepOutcome = null | 'failed' | number

/** The outcome of each post-collection publish step. */
export type AfterCollectionOutcome = { lists: IpfsStepOutcome; images: IpfsStepOutcome }

const NOT_RUN: AfterCollectionOutcome = { lists: null, images: null }
const FAILED: AfterCollectionOutcome = { lists: 'failed', images: 'failed' }

/** What one post-collection publish needs. */
export type AfterCollectionOptions = {
  environment: IpfsSettingsEnvironment
  /** Writes one line of operator output. */
  log: (text: string) => void
  publishLists: (settings: IpfsSettings) => Promise<PublishListsSummary>
  publishImages: (settings: IpfsSettings) => Promise<ImagePublishSummary>
  /** Opens the session that holds the publishing lock while the steps run. */
  publishingLock: PublishingLockProvider
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Runs one publish step, logs its summary or its failure, and returns its outcome. Never throws. */
const runStep = async (
  label: string,
  step: () => Promise<{ failures: unknown[] }>,
  log: (text: string) => void,
): Promise<IpfsStepOutcome> => {
  try {
    const summary = await step()
    log(`ipfs ${label}: ${JSON.stringify(summary)}`)
    return summary.failures.length
  } catch (error) {
    log(`ipfs ${label} failed, the collection pass is unaffected: ${errorMessage(error)}`)
    return 'failed'
  }
}

/**
 * Runs the publish steps after a collection pass. Never throws.
 *
 * @param options See {@link AfterCollectionOptions}.
 * @returns The outcome of each step. See {@link IpfsStepOutcome}.
 */
export async function publishAfterCollection(options: AfterCollectionOptions): Promise<AfterCollectionOutcome> {
  const { environment, log, publishLists, publishImages, publishingLock } = options
  let settings: IpfsSettings
  try {
    settings = readIpfsSettings(environment)
  } catch (error) {
    log(`ipfs publishing skipped: ${errorMessage(error)}`)
    return FAILED
  }
  if (!settings.pinataToken) {
    log('ipfs publishing skipped: IPFS_PUBLISH_PINATA_TOKEN is not set')
    return NOT_RUN
  }
  const runSteps = async (): Promise<AfterCollectionOutcome> => ({
    lists: await runStep('publish-lists', () => publishLists(settings), log),
    images: await runStep('publish-images', () => publishImages(settings), log),
  })
  try {
    const outcome = await withPublishingLock(publishingLock, runSteps)
    if (!outcome.acquired) {
      log('ipfs publishing skipped: another IPFS publishing run is in progress')
      return NOT_RUN
    }
    return outcome.result
  } catch (error) {
    log(`ipfs publishing skipped, the collection pass is unaffected: ${errorMessage(error)}`)
    return FAILED
  }
}
