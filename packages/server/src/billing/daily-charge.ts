/**
 * @module billing/daily-charge
 * The once-a-day charge. For each account that owns pins it charges one day's cost per pinned contract, then
 * applies the grace rule to the balance that results. Charging is idempotent per account and UTC day (the
 * `usage_daily` key), so a collection pass that runs four times a day charges each account once.
 */
import { decideGrace, dailyContractCostMicroDollars, utcDay } from './charge'
import type { ContractKey, OwnedPin } from './pins'
import type { DailyChargeRow } from './pin-store'

/** What the charge job reads and writes. `pin-store.ts` provides it on Postgres; tests pass fakes. */
export type DailyChargeStore = {
  listAccountsWithPins: () => Promise<string[]>
  /** Accounts whose grace period is recorded. They are visited even without pins, so grace clears once the balance is positive. */
  listAccountsInGrace: () => Promise<string[]>
  listOwnedPins: (walletAddress: string) => Promise<OwnedPin[]>
  recordDailyCharge: (row: DailyChargeRow) => Promise<boolean>
  /** One account's balance in micro-dollars, the sum of its ledger. */
  balanceMicroDollars: (walletAddress: string) => Promise<number>
  readGraceStartedAt: (walletAddress: string) => Promise<Date | null>
  writeGraceStartedAt: (walletAddress: string, graceStartedAt: Date | null) => Promise<void>
}

/** What one run did. */
export type DailyChargeOutcome = { accountsCharged: number; pinsReleased: number }

/**
 * Runs the daily charge once.
 *
 * @param input The store, the release that unpins one contract, the monthly slot price, the grace length in
 *   days, and the moment.
 * @returns How many accounts were charged today and how many pins were released by grace.
 */
export const runDailyCharge = async ({
  store,
  releasePin,
  slotMonthlyDollars,
  graceDays,
  now,
}: {
  store: DailyChargeStore
  releasePin: (key: ContractKey) => Promise<void>
  slotMonthlyDollars: number
  graceDays: number
  now: Date
}): Promise<DailyChargeOutcome> => {
  const day = utcDay(now)
  const dailyMicroDollars = dailyContractCostMicroDollars({ slotMonthlyDollars, now })
  let accountsCharged = 0
  let pinsReleased = 0
  const wallets = new Set([...(await store.listAccountsWithPins()), ...(await store.listAccountsInGrace())])
  for (const walletAddress of wallets) {
    const pins = await store.listOwnedPins(walletAddress)
    if (pins.length > 0) {
      const charged = await store.recordDailyCharge({
        walletAddress,
        day,
        contractsPinned: pins.length,
        itemsStored: pins.reduce((total, pin) => total + pin.itemsStored, 0),
        bytesStored: pins.reduce((total, pin) => total + pin.bytesStored, 0),
        amountChargedMicroDollars: dailyMicroDollars * pins.length,
        now,
      })
      if (charged) accountsCharged += 1
    }
    const graceStartedAt = await store.readGraceStartedAt(walletAddress)
    const decision = decideGrace({
      balanceMicroDollars: await store.balanceMicroDollars(walletAddress),
      graceStartedAt,
      now,
      graceDays,
    })
    if (decision.graceStartedAt?.getTime() !== graceStartedAt?.getTime()) {
      await store.writeGraceStartedAt(walletAddress, decision.graceStartedAt)
    }
    if (!decision.release) continue
    for (const pin of pins) {
      await releasePin({ chainId: pin.chainId, contract: pin.contract })
      pinsReleased += 1
    }
  }
  return { accountsCharged, pinsReleased }
}
