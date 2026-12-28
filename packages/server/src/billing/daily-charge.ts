/**
 * @module billing/daily-charge
 * The once-a-day charge. For each account that owns pins it charges one day's cost per pinned contract, then
 * applies the grace rule to the balance that results. Each pin is charged at most once per UTC day (the
 * `pin_daily_charge` key), so a collection pass that runs four times a day charges each pin once, and a pin added
 * after the day's run was charged when it was pinned.
 */
import { decideGrace, dailyContractCostMicroDollars, utcDay } from './charge'
import type { OwnedContractKey, OwnedPin } from './pins'
import type { PinDayCharge, UsageSnapshotRow } from './pin-store'

/** What the charge job reads and writes. `pin-store.ts` provides it on Postgres; tests pass fakes. */
export type DailyChargeStore = {
  listAccountsWithPins: () => Promise<string[]>
  /** Accounts whose grace period is recorded. They are visited even without pins, so grace clears once the balance is positive. */
  listAccountsInGrace: () => Promise<string[]>
  listOwnedPins: (walletAddress: string) => Promise<OwnedPin[]>
  /** Charges one pin for one day, once. True only for the call that charged it. */
  recordPinCharge: (charge: PinDayCharge) => Promise<boolean>
  /** Writes an account's usage figures for one day. */
  recordUsageSnapshot: (row: UsageSnapshotRow) => Promise<void>
  /** One account's balance in micro-dollars, the sum of its ledger. */
  balanceMicroDollars: (walletAddress: string) => Promise<number>
  readGraceStartedAt: (walletAddress: string) => Promise<Date | null>
  writeGraceStartedAt: (walletAddress: string, graceStartedAt: Date | null) => Promise<void>
}

/** What one run did. `accountsCharged` counts accounts with at least one pin charged by this run. */
export type DailyChargeOutcome = { accountsCharged: number; pinsReleased: number }

/**
 * Runs the daily charge once.
 *
 * @param input The store, the release that unpins one contract of an account (true when it did), the monthly slot
 *   price, the grace length in days, and the moment.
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
  releasePin: (key: OwnedContractKey) => Promise<boolean>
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
      let chargedAnyPin = false
      for (const pin of pins) {
        const charged = await store.recordPinCharge({
          walletAddress,
          chainId: pin.chainId,
          contract: pin.contract,
          day,
          amountChargedMicroDollars: dailyMicroDollars,
        })
        if (charged) chargedAnyPin = true
      }
      await store.recordUsageSnapshot({
        walletAddress,
        day,
        contractsPinned: pins.length,
        itemsStored: pins.reduce((total, pin) => total + pin.itemsStored, 0),
        bytesStored: pins.reduce((total, pin) => total + pin.bytesStored, 0),
      })
      if (chargedAnyPin) accountsCharged += 1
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
      if (await releasePin({ walletAddress, chainId: pin.chainId, contract: pin.contract })) pinsReleased += 1
    }
  }
  return { accountsCharged, pinsReleased }
}
