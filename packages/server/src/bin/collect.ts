import * as collect from '../collect'
import * as args from '../args'
import { cleanup } from '../cleanup'
import * as db from '../db'
import { setDoesRender } from '../log/App'
import { startMemoryReporting } from '../server/memory'
import * as paths from '../paths'
import { applySharpLimits } from '../sharp-limits'
import { initializeImageStore } from '../image-store'
import { isRefreshEnabled, refreshSubmodulesForProviders } from '../submodule-refresh'
import { publishAfterCollection } from '../ipfs/after-collection'
import { runDailyChargeForProduction } from './daily-charge'
import { invalidateStoredItemsAfterCollection } from '../item-image/invalidation-pass'
import {
  prewarmConfiguredContractsAfterCollection,
  reconcileConfiguredContractsAfterCollection,
} from '../item-image/follow-pass'
import { publishImagesWithSettings, publishListsWithSettings, publishingLock } from './ipfs-publishers'
import { insertCollectPass } from '../db/collect-pass'
import { persistGatewayScores, restoreGatewayScores } from '../db/gateway-scores'
import { gatewayScores } from '@gibs/utils/fetch'
import {
  intervalSecondsFrom,
  recordCollectPass,
  type CollectPassIpfs,
  type CollectPassResult,
} from '../collect/pass-record'
import _ from 'lodash'
const { providers, logger, concurrency } = args.collect()

applySharpLimits()
initializeImageStore()
setDoesRender(logger === 'terminal')

async function runCollect() {
  const startedAt = new Date()
  const intervalSeconds = intervalSecondsFrom(process.env['COLLECT_INTERVAL_SECONDS'])
  let passResult: CollectPassResult = { failedProviders: [], failureReasons: {} }
  let crashed = false
  let ipfs: CollectPassIpfs = { lists: null, images: null }
  const providerList = providers()
  console.log('collect config: %o', {
    providers: providerList,
    logger,
    concurrency,
    count: providerList.length,
  })
  // This job runs several providers at once, each buffering remote lists and images, and
  // it has never reported what that costs. The closing reading in `finally` is the one
  // worth reading: it carries the peak across the whole run, including the stretch after
  // the last tick, which is where a batch job usually finishes its heaviest work.
  const memory = startMemoryReporting()
  try {
    // Newest artwork before anything reads it. A repository that cannot be fetched keeps the
    // copy already on disk, so a network failure never stops the run.
    if (isRefreshEnabled(process.env['REFRESH_SUBMODULES'])) {
      await refreshSubmodulesForProviders(paths.submodules, providerList, console.log)
    }
    await db.migrate()
    // Gateways paused by an earlier pass stay paused. A failed load starts this pass with none.
    await restoreGatewayScores(gatewayScores, { log: console.log })
    await db.purgeExpiredCache().catch(_.noop)
    passResult = await collect.main(providerList, logger, concurrency)
    // Charging never throws; a failure is logged and the next pass tries again.
    await runDailyChargeForProduction({ log: console.log })
    // Forgets item pictures the chains' events made stale. It never throws, so it cannot fail the pass.
    await invalidateStoredItemsAfterCollection()
    // Keeps the contracts of ITEM_FOLLOWED_CONTRACTS pinned. It never throws.
    await reconcileConfiguredContractsAfterCollection()
    // Publishing never throws; a failure is logged and the next pass runs as usual.
    ipfs = await publishAfterCollection({
      environment: process.env,
      log: console.log,
      publishLists: (settings) => publishListsWithSettings({ settings, dryRun: false, concurrency: 1 }),
      publishImages: (settings) => publishImagesWithSettings({ settings, dryRun: false }),
      publishingLock,
    })
    // Prewarming runs last: it is time-bounded and fetches pictures, so nothing else waits on it. It never throws.
    await prewarmConfiguredContractsAfterCollection()
  } catch (err) {
    crashed = true
    console.error('Collection failed:', err)
  } finally {
    await recordCollectPass(
      { startedAt, endedAt: new Date(), intervalSeconds, ...passResult, crashed, ipfs },
      { write: insertCollectPass, log: console.log },
    )
    await persistGatewayScores(gatewayScores, { log: console.log })
    memory.stop()
    memory.reportNow()
    await cleanup()
  }
}

runCollect()
