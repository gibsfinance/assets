/**
 * @module item-image/follow-pass
 * The collector's entry points for `ITEM_FOLLOWED_CONTRACTS`. Reconcile runs after the invalidation pass; prewarm runs
 * last in `bin/collect.ts`, after publishing, so a slow prewarm delays nothing else. Neither throws, so neither can
 * fail the collection pass.
 */
import config from '../../config'
import { readerForChain, detectPinStandard } from '../billing/pin-chain'
import { getDrizzle } from '../db/drizzle'
import { log } from '../logger'
import { answerItemPicture } from '../server/image/item-handlers'
import {
  prewarmFollowedContracts,
  reconcileFollowedContracts,
  type FollowDependencies,
  type PrewarmLimits,
} from './follow'
import { drizzleFollowStorage } from './follow-storage'
import { itemStore } from './item-store'

/** The storage, chain reads and item writes the follow rules use, wired to the database and the item store. */
function followDependencies(): FollowDependencies {
  const store = itemStore()
  const storage = drizzleFollowStorage(getDrizzle())
  return {
    storage,
    readerFor: readerForChain,
    detect: (target) => detectPinStandard(target.chainId, target.contract as `0x${string}`),
    unpin: async (target) => {
      await storage.forgetCursor(target)
      return store.unpinContract(target)
    },
    answer: answerItemPicture,
    offer: store.offer,
    log,
  }
}

/** Makes the configuration pins match `ITEM_FOLLOWED_CONTRACTS`. */
export async function reconcileConfiguredContractsAfterCollection(): Promise<void> {
  try {
    const { added, removed } = await reconcileFollowedContracts(config.itemFollowedContracts, followDependencies())
    log('item follow: %d pin(s) added, %d removed', added, removed)
  } catch {
    log('item follow: reconcile could not run, skipped')
  }
}

/** Prewarms the configured contracts, within `ITEM_FOLLOW_PREWARM_PER_PASS` pictures and `ITEM_FOLLOW_PREWARM_SECONDS`. */
export async function prewarmConfiguredContractsAfterCollection(): Promise<void> {
  try {
    const limits: PrewarmLimits = {
      budget: config.itemFollowPrewarmPerPass,
      deadline: Date.now() + config.itemFollowPrewarmSeconds * 1000,
      now: () => Date.now(),
    }
    const fetched = await prewarmFollowedContracts(config.itemFollowedContracts, limits, followDependencies())
    log('item follow: %d picture(s) fetched', fetched)
  } catch {
    log('item follow: prewarm could not run, skipped')
  }
}
