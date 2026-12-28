import { describe, expect, it } from 'vitest'
import { runDailyCharge, type DailyChargeStore } from './daily-charge'
import type { PinDayCharge } from './pin-store'
import type { OwnedPin } from './pins'

const DAY_MS = 24 * 60 * 60 * 1000
const GRACE_DAYS = 7
const WALLET = '0x00000000000000000000000000000000000000a1'
const NO_PINS = '0x00000000000000000000000000000000000000e5'
const T0 = new Date('2026-12-01T06:00:00.000Z')
const PIN_ONE: OwnedPin = {
  chainId: 1,
  contract: '0x01',
  standard: 'erc721',
  name: null,
  pinnedAt: T0,
  itemsStored: 3,
  bytesStored: 100,
}
const PIN_TWO: OwnedPin = {
  chainId: 1,
  contract: '0x02',
  standard: 'erc1155',
  name: null,
  pinnedAt: T0,
  itemsStored: 2,
  bytesStored: 50,
}
const DAILY_MICRO = 322_581 // $10 over December's 31 days

/**
 * An in-memory charge store. Balances and grace starts are per wallet. `NO_PINS` has grace recorded but owns
 * nothing, as an account does after its pins were released.
 */
const memoryChargeStore = (initial: { balances: Record<string, number>; grace: Record<string, Date | null> }) => {
  const balances = new Map(Object.entries(initial.balances))
  const grace = new Map(Object.entries(initial.grace))
  const charges: PinDayCharge[] = []
  const graceWrites: (Date | null)[] = []
  const store: DailyChargeStore = {
    listAccountsWithPins: async () => [WALLET],
    listAccountsInGrace: async () =>
      [...grace.entries()].filter(([, started]) => started !== null).map(([wallet]) => wallet),
    listOwnedPins: async (wallet) => (wallet === WALLET ? [PIN_ONE, PIN_TWO] : []),
    recordPinCharge: async (row) => {
      if (
        charges.some(
          (existing) =>
            existing.day === row.day &&
            existing.walletAddress === row.walletAddress &&
            existing.chainId === row.chainId &&
            existing.contract === row.contract,
        )
      )
        return false
      charges.push(row)
      return true
    },
    recordUsageSnapshot: async () => {},
    balanceMicroDollars: async (wallet) => balances.get(wallet) ?? 0,
    readGraceStartedAt: async (wallet) => grace.get(wallet) ?? null,
    writeGraceStartedAt: async (wallet, graceStartedAt) => {
      graceWrites.push(graceStartedAt)
      grace.set(wallet, graceStartedAt)
    },
  }
  return { store, charges, graceWrites, grace }
}

describe('runDailyCharge', () => {
  it('charges one day per pinned contract, once per UTC day', async () => {
    const { store, charges } = memoryChargeStore({ balances: { [WALLET]: 5_000_000 }, grace: {} })
    const releases: unknown[] = []
    const run = (now: Date) =>
      runDailyCharge({
        store,
        releasePin: async (key) => {
          releases.push(key)
          return true
        },
        slotMonthlyDollars: 10,
        graceDays: GRACE_DAYS,
        now,
      })

    expect(await run(T0)).toEqual({ accountsCharged: 1, pinsReleased: 0 })
    expect(charges).toHaveLength(2)
    expect(charges.map((charge) => charge.amountChargedMicroDollars)).toEqual([DAILY_MICRO, DAILY_MICRO])
    expect(charges.every((charge) => charge.walletAddress === WALLET && charge.day === '2026-12-01')).toBe(true)
    // A second pass the same day charges nothing more.
    expect(await run(new Date(T0.getTime() + 6 * 60 * 60 * 1000))).toEqual({ accountsCharged: 0, pinsReleased: 0 })
    expect(charges).toHaveLength(2)
    expect(releases).toEqual([])
  })

  it('starts grace when the balance is at or below zero, and does not write it again while it runs', async () => {
    const { store, graceWrites } = memoryChargeStore({ balances: {}, grace: {} })
    const run = (now: Date) =>
      runDailyCharge({ store, releasePin: async () => true, slotMonthlyDollars: 10, graceDays: GRACE_DAYS, now })

    await run(T0)
    await run(new Date(T0.getTime() + DAY_MS))
    expect(graceWrites).toEqual([T0])
  })

  it('releases the account pins once grace has run out', async () => {
    const { store, graceWrites } = memoryChargeStore({ balances: {}, grace: { [WALLET]: T0 } })
    const released: unknown[] = []
    const outcome = await runDailyCharge({
      store,
      releasePin: async (key) => {
        released.push(key)
        return true
      },
      slotMonthlyDollars: 10,
      graceDays: GRACE_DAYS,
      now: new Date(T0.getTime() + GRACE_DAYS * DAY_MS),
    })
    expect(outcome).toEqual({ accountsCharged: 1, pinsReleased: 2 })
    expect(released).toEqual([
      { walletAddress: WALLET, chainId: 1, contract: '0x01' },
      { walletAddress: WALLET, chainId: 1, contract: '0x02' },
    ])
    expect(graceWrites).toEqual([])
  })

  it('does not count a pin the release refuses', async () => {
    const { store } = memoryChargeStore({ balances: {}, grace: { [WALLET]: T0 } })
    const outcome = await runDailyCharge({
      store,
      releasePin: async () => false,
      slotMonthlyDollars: 10,
      graceDays: GRACE_DAYS,
      now: new Date(T0.getTime() + GRACE_DAYS * DAY_MS),
    })
    expect(outcome).toEqual({ accountsCharged: 1, pinsReleased: 0 })
  })

  it('clears grace when a top-up makes the balance positive, for an account that owns no pins', async () => {
    const { store, grace, graceWrites } = memoryChargeStore({
      balances: { [WALLET]: 1_000_000, [NO_PINS]: 1_000_000 },
      grace: { [NO_PINS]: T0 },
    })
    const outcome = await runDailyCharge({
      store,
      releasePin: async () => true,
      slotMonthlyDollars: 10,
      graceDays: GRACE_DAYS,
      now: T0,
    })
    expect(outcome).toEqual({ accountsCharged: 1, pinsReleased: 0 })
    expect(graceWrites).toEqual([null])
    expect(grace.get(NO_PINS)).toBeNull()
  })
})
