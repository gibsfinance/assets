import { describe, expect, it, vi } from 'vitest'
import { chooseRowsWithinSlot, createStandardCache, fitsWithinSlot, type OwnedContractKey } from './pins'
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
            name: null,
            pinnedAt: NOW,
            itemsStored: 0,
            bytesStored: 0,
          }
        }),
    insertOwnedPin: async (input) => {
      inserted.push(input)
      owners.set(`${input.chainId}:${input.contract}`, input.walletAddress)
      return 'created'
    },
  }
  return { store, owners, inserted }
}

describe('createOwnedPin', () => {
  const base = {
    key: KEY,
    walletAddress: WALLET,
    balanceMicroDollars: 1_000_000,
    dailyMicroDollars: 300_000,
    now: NOW,
    detectName: async () => null,
  }

  it('refuses a contract that is already pinned, by anyone', async () => {
    const { store } = memoryPinStore({ [`${KEY.chainId}:${KEY.contract}`]: null })
    const outcome = await createOwnedPin({ ...base, store, detectStandard: async () => 'erc721' })
    expect(outcome).toEqual({ outcome: 'already-pinned' })
  })

  it('refuses a contract the configuration already pins, as already pinned', async () => {
    // A configured pin has no owner, so the store reports it the way it reports a manual pin: pinned, by no account.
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
    expect(outcome).toEqual({ outcome: 'created', standard: 'erc1155', name: null })
    expect(inserted).toEqual([
      { ...KEY, walletAddress: WALLET, standard: 'erc1155', name: null, now: NOW, dailyMicroDollars: 300_000 },
    ])
  })

  it('reports insufficient-credit when the store finds the balance short under its lock', async () => {
    const store: PinStore = {
      findPinOwner: async () => undefined,
      listOwnedPins: async () => [],
      insertOwnedPin: async () => 'insufficient-credit',
    }
    const outcome = await createOwnedPin({ ...base, store, detectStandard: async () => 'erc721' })
    expect(outcome).toEqual({ outcome: 'insufficient-credit' })
  })

  it('reports already-pinned when another request wrote the pin first', async () => {
    const store: PinStore = {
      findPinOwner: async () => undefined,
      listOwnedPins: async () => [],
      insertOwnedPin: async () => 'already-pinned',
    }
    const outcome = await createOwnedPin({ ...base, store, detectStandard: async () => 'erc721' })
    expect(outcome).toEqual({ outcome: 'already-pinned' })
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

describe('deleteOwnedPin', () => {
  it('removes the account own pin through one release, and reports deleted', async () => {
    const released: OwnedContractKey[] = []
    const outcome = await deleteOwnedPin({
      releasePin: async (key) => {
        released.push(key)
        return true
      },
      key: KEY,
      walletAddress: WALLET,
    })
    expect(outcome).toBe('deleted')
    expect(released).toEqual([{ ...KEY, walletAddress: WALLET }])
  })

  it('reports not-found when the release deletes no row: another account, an owner-less pin, or no pin', async () => {
    const outcome = await deleteOwnedPin({ releasePin: async () => false, key: KEY, walletAddress: OTHER })
    expect(outcome).toBe('not-found')
  })
})

describe('slot rules', () => {
  const caps = { itemCap: 2, byteCap: 100 }

  it('fits a picture only while one more item and its bytes stay under both caps', () => {
    expect(fitsWithinSlot({ itemsStored: 1, bytesStored: 50 }, 50, caps)).toBe(true)
    expect(fitsWithinSlot({ itemsStored: 2, bytesStored: 0 }, 1, caps)).toBe(false)
    expect(fitsWithinSlot({ itemsStored: 0, bytesStored: 60 }, 41, caps)).toBe(false)
  })

  it('takes hot pictures most recent first, skips one that would pass a cap, and leaves the rest hot', () => {
    const rows = [
      { id: 'a', byteSize: 60 },
      { id: 'b', byteSize: 50 },
      { id: 'c', byteSize: 10 },
    ]
    expect(chooseRowsWithinSlot(rows, caps).map((row) => row.id)).toEqual(['a', 'c'])
  })
})

describe('createStandardCache', () => {
  it('reads the chain once while the answer is fresh, and again after it expires', async () => {
    let at = 0
    const reads: string[] = []
    const cached = createStandardCache({
      now: () => at,
      ttlMs: 100,
      read: async ({ contract }) => {
        reads.push(contract)
        return 'erc721'
      },
    })
    expect(await cached(KEY)).toBe('erc721')
    expect(await cached(KEY)).toBe('erc721')
    expect(reads).toHaveLength(1)
    at = 100
    await cached(KEY)
    expect(reads).toHaveLength(2)
  })

  it('does not remember a failed read', async () => {
    let failing = true
    const cached = createStandardCache({
      now: () => 0,
      ttlMs: 100,
      read: async () => {
        if (failing) throw new Error('chain down')
        return null
      },
    })
    await expect(cached(KEY)).rejects.toThrow('chain down')
    failing = false
    expect(await cached(KEY)).toBeNull()
  })
})

describe('createStandardCache bounds', () => {
  it('evicts the oldest answer once the limit is reached', async () => {
    const read = vi.fn(async (key: { contract: string }) => key.contract)
    const cache = createStandardCache({ now: () => 0, ttlMs: 1000, read, maxEntries: 2 })
    await cache({ chainId: 1, contract: 'a' })
    await cache({ chainId: 1, contract: 'b' })
    await cache({ chainId: 1, contract: 'c' })
    await cache({ chainId: 1, contract: 'c' })
    expect(read).toHaveBeenCalledTimes(3)
    await cache({ chainId: 1, contract: 'a' })
    expect(read).toHaveBeenCalledTimes(4)
  })

  it('drops answers whose time is up before it stores a new one', async () => {
    let clock = 0
    const read = vi.fn(async () => 'standard')
    const cache = createStandardCache({ now: () => clock, ttlMs: 10, read, maxEntries: 2 })
    await cache({ chainId: 1, contract: 'a' })
    await cache({ chainId: 1, contract: 'b' })
    clock = 20
    await cache({ chainId: 1, contract: 'c' })
    await cache({ chainId: 1, contract: 'd' })
    expect(read).toHaveBeenCalledTimes(4)
  })

  it('reads again once an answer expires', async () => {
    let clock = 0
    const read = vi.fn(async () => 'standard')
    const cache = createStandardCache({ now: () => clock, ttlMs: 10, read })
    await cache({ chainId: 1, contract: 'a' })
    clock = 10
    await cache({ chainId: 1, contract: 'a' })
    expect(read).toHaveBeenCalledTimes(2)
  })
})
