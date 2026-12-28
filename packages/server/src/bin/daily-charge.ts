/**
 * @module bin/daily-charge
 * The production wiring of the daily charge, run after each collection pass (`bin/collect.ts`). It never throws:
 * a failure is logged and the next pass tries again. The charge is written once per account and UTC day, so a
 * retry cannot charge twice.
 */
import config from '../../config'
import { runDailyCharge } from '../billing/daily-charge'
import { createPostgresPinStore, releaseProductionPin } from '../billing/pin-store'
import { getProductionBillingStore } from '../billing/postgres-store'
import { getDrizzle } from '../db/drizzle'

/**
 * Runs the daily charge against the production database.
 *
 * @param options.log Writes one line per outcome or failure.
 */
export const runDailyChargeForProduction = async ({ log }: { log: (line: string) => void }): Promise<void> => {
  try {
    const billing = await getProductionBillingStore()
    const pins = createPostgresPinStore(getDrizzle())
    const outcome = await runDailyCharge({
      store: {
        ...pins,
        balanceMicroDollars: (walletAddress) => billing.sumLedger({ walletAddress }),
      },
      releasePin: releaseProductionPin,
      slotMonthlyDollars: config.billing.slotMonthlyDollars,
      graceDays: config.billing.graceDays,
      now: new Date(),
    })
    log(`daily charge: ${outcome.accountsCharged} account(s) charged, ${outcome.pinsReleased} pin(s) released`)
  } catch (error) {
    log(`daily charge failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}
