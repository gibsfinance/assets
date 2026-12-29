import { beforeEach, describe, expect, it, vi } from 'vitest'
import { detectPinStandard, readerForChain } from '../billing/pin-chain'
import { answerItemPicture } from '../server/image/item-handlers'
import { log } from '../logger'
import { prewarmConfiguredContractsAfterCollection, reconcileConfiguredContractsAfterCollection } from './follow-pass'
import { prewarmFollowedContracts, reconcileFollowedContracts, type FollowDependencies } from './follow'

const { storage, store } = vi.hoisted(() => ({
  storage: { forgetCursor: vi.fn(async () => undefined) },
  store: { unpinContract: vi.fn(async () => 1), offer: vi.fn(async () => undefined) },
}))

const CONTRACT = `0x${'a'.repeat(40)}`

vi.mock('../../config', () => ({
  default: {
    itemFollowedContracts: [{ chainId: 1, contract: `0x${'a'.repeat(40)}` }],
    itemFollowPrewarmPerPass: 5,
    itemFollowPrewarmSeconds: 300,
  },
}))
vi.mock('../billing/pin-chain', () => ({ readerForChain: vi.fn(), detectPinStandard: vi.fn() }))
vi.mock('../db/drizzle', () => ({ getDrizzle: () => ({}) }))
vi.mock('../logger', () => ({ log: vi.fn() }))
vi.mock('../server/image/item-handlers', () => ({ answerItemPicture: vi.fn() }))
vi.mock('./follow', () => ({
  reconcileFollowedContracts: vi.fn(async () => ({ added: 1, removed: 2 })),
  prewarmFollowedContracts: vi.fn(async () => 4),
}))
vi.mock('./follow-storage', () => ({ drizzleFollowStorage: () => storage }))
vi.mock('./item-store', () => ({ itemStore: () => store }))

/** The dependencies the pass handed to the rules on its last run. */
const passedDependencies = (): FollowDependencies => vi.mocked(reconcileFollowedContracts).mock.calls[0][1]

beforeEach(() => {
  vi.clearAllMocks()
})

describe('reconcileConfiguredContractsAfterCollection', () => {
  it('reconciles the configured contracts and logs the counts', async () => {
    await reconcileConfiguredContractsAfterCollection()
    expect(reconcileFollowedContracts).toHaveBeenCalledWith([{ chainId: 1, contract: CONTRACT }], expect.any(Object))
    expect(prewarmFollowedContracts).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith('item follow: %d pin(s) added, %d removed', 1, 2)
  })

  it('wires the chain, detection, unpin, answer and offer to the process', async () => {
    await reconcileConfiguredContractsAfterCollection()
    const dependencies = passedDependencies()
    const target = { chainId: 1, contract: CONTRACT }
    await dependencies.readerFor(1)
    expect(readerForChain).toHaveBeenCalledWith(1)
    await dependencies.detect(target)
    expect(detectPinStandard).toHaveBeenCalledWith(1, target.contract)
    await dependencies.unpin(target)
    expect(storage.forgetCursor).toHaveBeenCalledWith(target)
    expect(store.unpinContract).toHaveBeenCalledWith(target)
    await dependencies.answer(1, { chainId: 1, address: target.contract as `0x${string}`, tokenNumber: 1n })
    expect(answerItemPicture).toHaveBeenCalledTimes(1)
    expect(dependencies.offer).toBe(store.offer)
  })

  it('logs and returns when the reconcile cannot run, so the collection pass is not failed', async () => {
    vi.mocked(reconcileFollowedContracts).mockRejectedValueOnce(new Error('database down'))
    await expect(reconcileConfiguredContractsAfterCollection()).resolves.toBeUndefined()
    expect(log).toHaveBeenCalledWith('item follow: reconcile could not run, skipped')
  })
})

describe('prewarmConfiguredContractsAfterCollection', () => {
  it('prewarms within the per-pass budget and the wall-clock limit, and logs the count', async () => {
    const before = Date.now()
    await prewarmConfiguredContractsAfterCollection()
    const [contracts, limits] = vi.mocked(prewarmFollowedContracts).mock.calls[0]
    expect(contracts).toEqual([{ chainId: 1, contract: CONTRACT }])
    expect(limits.budget).toBe(5)
    expect(limits.deadline).toBeGreaterThanOrEqual(before + 300_000)
    expect(limits.deadline).toBeLessThanOrEqual(Date.now() + 300_000)
    expect(limits.now()).toBeLessThanOrEqual(Date.now())
    expect(log).toHaveBeenCalledWith('item follow: %d picture(s) fetched', 4)
  })

  it('logs and returns when the prewarm cannot run, so the collection pass is not failed', async () => {
    vi.mocked(prewarmFollowedContracts).mockRejectedValueOnce(new Error('chain down'))
    await expect(prewarmConfiguredContractsAfterCollection()).resolves.toBeUndefined()
    expect(log).toHaveBeenCalledWith('item follow: prewarm could not run, skipped')
  })
})
