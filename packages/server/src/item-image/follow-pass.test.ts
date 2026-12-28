import { beforeEach, describe, expect, it, vi } from 'vitest'
import { detectPinStandard, readerForChain } from '../billing/pin-chain'
import { answerItemPicture } from '../server/image/item-handlers'
import { log } from '../logger'
import { followConfiguredContractsAfterCollection } from './follow-pass'
import { prewarmFollowedContracts, reconcileFollowedContracts, type FollowDependencies } from './follow'

const { storage, store } = vi.hoisted(() => ({
  storage: { forgetCursor: vi.fn(async () => undefined) },
  store: { unpinContract: vi.fn(async () => 1), offer: vi.fn(async () => undefined) },
}))

vi.mock('../../config', () => ({
  default: { itemFollowedContracts: [{ chainId: 1, contract: `0x${'a'.repeat(40)}` }], itemFollowPrewarmPerPass: 5 },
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

describe('followConfiguredContractsAfterCollection', () => {
  it('reconciles the configured contracts, prewarms them, and logs the counts', async () => {
    await followConfiguredContractsAfterCollection()
    expect(reconcileFollowedContracts).toHaveBeenCalledWith(
      [{ chainId: 1, contract: `0x${'a'.repeat(40)}` }],
      expect.any(Object),
    )
    expect(prewarmFollowedContracts).toHaveBeenCalledWith(
      [{ chainId: 1, contract: `0x${'a'.repeat(40)}` }],
      5,
      expect.any(Object),
    )
    expect(log).toHaveBeenCalledWith('item follow: %d pin(s) added, %d removed, %d picture(s) fetched', 1, 2, 4)
  })

  it('wires the chain, detection, unpin, answer and offer to the process', async () => {
    await followConfiguredContractsAfterCollection()
    const dependencies = passedDependencies()
    const target = { chainId: 1, contract: `0x${'a'.repeat(40)}` }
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

  it('logs and returns when the pass cannot run, so the collection pass is not failed', async () => {
    vi.mocked(reconcileFollowedContracts).mockRejectedValueOnce(new Error('database down'))
    await expect(followConfiguredContractsAfterCollection()).resolves.toBeUndefined()
    expect(log).toHaveBeenCalledWith('item follow: pass could not run, skipped')
  })
})
