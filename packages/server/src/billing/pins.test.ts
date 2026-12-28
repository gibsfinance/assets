import { describe, expect, it } from 'vitest'
import {
  createOwnedPin,
  createPinRateLimiter,
  deleteOwnedPin,
  usageDays,
  utcDayOffset,
  type ContractKey,
  type OwnedPin,
  type PinStore,
} from './pins'

const WALLET = '0x00000000000000000000000000000000000000a1'
const OTHER = '0x00000000000000000000000000000000000000b2'
const KEY: ContractKey = { chainId: 84532, contract: '0x00000000000000000000000000000000000000c3' }
const NOW = new Date('2026-12-27T12:00:00.000Z')

/** An in-memory pin store: owners by contract, and the pins each account owns. */
const memoryPinStore = (initial: Record<string, string | null> = {}) => {
  const owners = new Map<string, string | null>(Object.entries(initial))
  const inserted: unknown[] = []
  const store: PinStore = {
    findPinOwner: async ({ chainId, contract }) => owners.get(`${chainId}:${contract}`),
    listOwnedPins: async (walletAddress): Promise<OwnedPin[]> =>
      [...owners.entries()]
        .filter(([, owner]) => owner === walletAddress)
        .map(([key]) => {
          const [chainId, contract] = key.split(':')
          return {
            chainId: Number(chainId),
            contract,
            standard: 'erc721',
            pinnedAt: NOW,
            itemsStored: 0,
            bytesStored: 0,
          }
        }),
    insertOwnedPin: async (input) => {
      inserted.push(input)
      owners.set(`${input.chainId}:${input.contract}`, input.walletAddress)
      return true
    },
  }
  return { store, owners, inserted }
}

describe('createOwnedPin', () => {
  const base = { key: KEY, walletAddress: WALLET, balanceMicroDollars: 1_000_000, dailyMicroDollars: 300_000, now: NOW }

  it('refuses a contract that is already pinned, by anyone', async () => {
    const { store } = memoryPinStore({ [`${KEY.chainId}:${KEY.contract}`]: null })
    const outcome = await createOwnedPin({ ...base, store, detectStandard: async () => 'erc721' })
    expect(outcome).toEqual({ outcome: 'already-pinned' })
  })

  it('refuses when the balance cannot cover one day, before any standard read', async () => {
    const { store } = memoryPinStore()
    let reads = 0
    const outcome = await createOwnedPin({
      ...base,
      balanceMicroDollars: 299_999,
      store,
      detectStandard: async () => {
        reads += 1
        return 'erc721'
      },
    })
    expect(outcome).toEqual({ outcome: 'insufficient-credit' })
    expect(reads).toBe(0)
  })

  it('refuses a contract with no item standard', async () => {
    const { store } = memoryPinStore()
    const outcome = await createOwnedPin({ ...base, store, detectStandard: async () => null })
    expect(outcome).toEqual({ outcome: 'not-a-token-contract' })
  })

  it('pins the contract for the account with its standard', async () => {
    const { store, inserted } = memoryPinStore()
    const outcome = await createOwnedPin({ ...base, store, detectStandard: async () => 'erc1155' })
    expect(outcome).toEqual({ outcome: 'created', standard: 'erc1155' })
    expect(inserted).toEqual([{ ...KEY, walletAddress: WALLET, standard: 'erc1155', now: NOW }])
  })

  it('reports already-pinned when another request wrote the pin first', async () => {
    const store: PinStore = {
      findPinOwner: async () => undefined,
      listOwnedPins: async () => [],
      insertOwnedPin: async () => false,
    }
    const outcome = await createOwnedPin({ ...base, store, detectStandard: async () => 'erc721' })
    expect(outcome).toEqual({ outcome: 'already-pinned' })
  })
})

describe('deleteOwnedPin', () => {
  it('removes the account own pin and releases it', async () => {
    const { store, owners } = memoryPinStore({ [`${KEY.chainId}:${KEY.contract}`]: WALLET })
    const released: ContractKey[] = []
    const outcome = await deleteOwnedPin({
      store,
      releasePin: async (key) => {
        released.push(key)
      },
      key: KEY,
      walletAddress: WALLET,
    })
    expect(outcome).toBe('deleted')
    expect(released).toEqual([KEY])
    expect(owners.size).toBe(1)
  })

  it("does not find another account's pin, and does not release it", async () => {
    const { store } = memoryPinStore({ [`${KEY.chainId}:${KEY.contract}`]: OTHER })
    let released = false
    const outcome = await deleteOwnedPin({
      store,
      releasePin: async () => {
        released = true
      },
      key: KEY,
      walletAddress: WALLET,
    })
    expect(outcome).toBe('not-found')
    expect(released).toBe(false)
  })

  it('does not find an owner-less pin (made by the admin command)', async () => {
    const { store } = memoryPinStore({ [`${KEY.chainId}:${KEY.contract}`]: null })
    const outcome = await deleteOwnedPin({ store, releasePin: async () => {}, key: KEY, walletAddress: WALLET })
    expect(outcome).toBe('not-found')
  })

  it('does not find a contract that is not pinned', async () => {
    const { store } = memoryPinStore()
    const outcome = await deleteOwnedPin({ store, releasePin: async () => {}, key: KEY, walletAddress: WALLET })
    expect(outcome).toBe('not-found')
  })
})

describe('utcDayOffset', () => {
  it('counts back whole UTC days', () => {
    expect(utcDayOffset(NOW, 0)).toBe('2026-12-27')
    expect(utcDayOffset(NOW, 27)).toBe('2026-11-30')
  })
})

describe('usageDays', () => {
  it('gives one entry per day, oldest first, with the balance at the end of each day', () => {
    const days = usageDays({
      days: 3,
      now: NOW,
      ledger: [
        { amountMicroDollars: 5_000_000, createdAt: new Date('2026-12-25T09:00:00.000Z') },
        { amountMicroDollars: -322_581, createdAt: new Date('2026-12-26T00:00:00.000Z') },
        { amountMicroDollars: -322_581, createdAt: new Date('2026-12-27T00:00:01.000Z') },
      ],
      usage: [
        { day: '2026-12-26', amountChargedMicroDollars: 322_581, contractsPinned: 1, itemsStored: 4, bytesStored: 900 },
      ],
    })
    expect(days).toEqual([
      {
        day: '2026-12-25',
        chargedMicroDollars: 0,
        contractsPinned: 0,
        itemsStored: 0,
        bytesStored: 0,
        balanceMicroDollars: 5_000_000,
      },
      {
        day: '2026-12-26',
        chargedMicroDollars: 322_581,
        contractsPinned: 1,
        itemsStored: 4,
        bytesStored: 900,
        balanceMicroDollars: 4_677_419,
      },
      {
        day: '2026-12-27',
        chargedMicroDollars: 0,
        contractsPinned: 0,
        itemsStored: 0,
        bytesStored: 0,
        balanceMicroDollars: 4_354_838,
      },
    ])
  })
})

describe('createPinRateLimiter', () => {
  it('allows the limit per window, then refuses until the window passes', () => {
    let clock = 0
    const limiter = createPinRateLimiter({ now: () => clock, limit: 2, windowMs: 1000 })
    expect([limiter.take(WALLET), limiter.take(WALLET), limiter.take(WALLET)]).toEqual([true, true, false])
    expect(limiter.take(OTHER)).toBe(true)
    clock = 1000
    expect(limiter.take(WALLET)).toBe(true)
  })
})
