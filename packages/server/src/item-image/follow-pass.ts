/**
 * @module item-image/follow-pass
 * The collector's entry point for `ITEM_FOLLOWED_CONTRACTS`. It runs after the collection pass (`bin/collect.ts`):
 * reconcile the configuration pins, then prewarm. It never throws, so it cannot fail the collection pass.
 */
import config from '../../config'
import { readerForChain, detectPinStandard } from '../billing/pin-chain'
import { getDrizzle } from '../db/drizzle'
import { log } from '../logger'
import { answerItemPicture } from '../server/image/item-handlers'
import { prewarmFollowedContracts, reconcileFollowedContracts, type FollowDependencies } from './follow'
import { drizzleFollowStorage } from './follow-storage'
import { itemStore } from './item-store'

/** Reconciles the configured contracts, then prewarms their pictures. */
export async function followConfiguredContractsAfterCollection(): Promise<void> {
  try {
    const store = itemStore()
    const storage = drizzleFollowStorage(getDrizzle())
    const dependencies: FollowDependencies = {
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
    const desired = config.itemFollowedContracts
    const { added, removed } = await reconcileFollowedContracts(desired, dependencies)
    const fetched = await prewarmFollowedContracts(desired, config.itemFollowPrewarmPerPass, dependencies)
    log('item follow: %d pin(s) added, %d removed, %d picture(s) fetched', added, removed, fetched)
  } catch {
    log('item follow: pass could not run, skipped')
  }
}
