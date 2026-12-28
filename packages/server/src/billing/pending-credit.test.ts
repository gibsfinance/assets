import { describe, expect, it, vi } from 'vitest'
import { createMemoryBillingStore } from './__testing__/memory-store'
import {
  creditSettledPayment,
  normalizeKey,
  recordAuthorization,
  recordSettlement,
  resolvePendingCredits,
} from './pending-credit'
import type { AuthorizationKey, BillingStore } from './store'

const WALLET = '0x00000000000000000000000000000000000000c3'
const TRANSACTION = `0x${'ab'.repeat(32)}`
const KEY: AuthorizationKey = { chain: 'eip155:84532', asset: '0xusdc', payer: '0xpayer', nonce: '0xnonce1' }
const ROW = { ...KEY, walletAddress: WALLET, amountMicroDollars: 5_000_000 }
const ONE_TRY = { attempts: 1, retryDelayMs: 0 }
const THREE_TRIES = { attempts: 3, retryDelayMs: 0 }
const NOW = new Date('2026-12-28T00:00:00Z')
const NEVER_USED = async () => false

/** A store whose write throws, as when the database refuses it. */
const refusing = (write: keyof BillingStore): BillingStore => {
  const store = createMemoryBillingStore()
  return {
    ...store,
    [write]: vi.fn(async () => {
      throw new Error(`${String(write)} refused`)
    }),
  }
}

describe('normalizeKey', () => {
  it('lowercases the asset, payer and nonce, so one payment has one key', () => {
    expect(normalizeKey({ chain: 'c', asset: '0xAB', payer: '0xCD', nonce: '0xEF' })).toEqual({
      chain: 'c',
      asset: '0xab',
      payer: '0xcd',
      nonce: '0xef',
    })
  })
})

describe('recordAuthorization', () => {
  it('records a pending authorisation, and reports false when every try fails', async () => {
    const store = createMemoryBillingStore()
    expect(await recordAuthorization({ store, row: ROW, retry: ONE_TRY })).toBe(true)
    expect(store.pendingCredits).toEqual([
      expect.objectContaining({ ...KEY, status: 'pending', transactionHash: null }),
    ])
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(await recordAuthorization({ store: refusing('recordPendingCredit'), row: ROW, retry: THREE_TRIES })).toBe(
      false,
    )
    logged.mockRestore()
  })
})

describe('recordSettlement', () => {
  it('keeps the transaction hash of a settled authorisation', async () => {
    const store = createMemoryBillingStore()
    await store.recordPendingCredit(ROW)
    expect(await recordSettlement({ store, key: KEY, transactionHash: TRANSACTION, retry: ONE_TRY })).toBe(true)
    expect(store.pendingCredits[0]).toMatchObject({ status: 'settled', transactionHash: TRANSACTION })
  })

  it('reports false when the settled mark cannot be written', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(
      await recordSettlement({
        store: refusing('markPendingSettled'),
        key: KEY,
        transactionHash: TRANSACTION,
        retry: ONE_TRY,
      }),
    ).toBe(false)
    logged.mockRestore()
  })
})

describe('creditSettledPayment', () => {
  it('credits a settled payment once, and reports a repeat as already credited', async () => {
    const store = createMemoryBillingStore()
    await store.recordPendingCredit(ROW)
    await store.markPendingSettled({ key: KEY, transactionHash: TRANSACTION })
    expect(await creditSettledPayment({ store, key: KEY, now: NOW, retry: ONE_TRY })).toBe('credited')
    expect(store.ledger).toHaveLength(1)
    expect(await creditSettledPayment({ store, key: KEY, now: NOW, retry: ONE_TRY })).toBe('already-credited')
    expect(store.ledger).toHaveLength(1)
  })

  it('reports unwritten when every try fails, and writes nothing', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(
      await creditSettledPayment({ store: refusing('creditSettledPayment'), key: KEY, now: NOW, retry: THREE_TRIES }),
    ).toBe('unwritten')
    logged.mockRestore()
  })
})

describe('resolvePendingCredits', () => {
  it('credits a settled row once: a second run finds nothing open', async () => {
    const store = createMemoryBillingStore()
    await store.recordPendingCredit(ROW)
    await store.markPendingSettled({ key: KEY, transactionHash: TRANSACTION })

    const first = await resolvePendingCredits({ store, now: NOW, authorizationUsed: NEVER_USED })
    expect(first).toEqual([expect.objectContaining({ outcome: 'credited' })])
    expect(store.ledger).toHaveLength(1)
    expect(await resolvePendingCredits({ store, now: NOW, authorizationUsed: NEVER_USED })).toEqual([])
    expect(store.ledger).toHaveLength(1)
  })

  it('expires a pending authorisation the chain never used, and credits nothing', async () => {
    const store = createMemoryBillingStore()
    await store.recordPendingCredit(ROW)
    const resolved = await resolvePendingCredits({ store, now: NOW, authorizationUsed: NEVER_USED })
    expect(resolved).toEqual([expect.objectContaining({ outcome: 'expired' })])
    expect(store.pendingCredits[0]?.status).toBe('expired')
    expect(store.ledger).toHaveLength(0)
  })

  it('holds a pending authorisation the chain used, since its transaction hash was lost', async () => {
    const store = createMemoryBillingStore()
    await store.recordPendingCredit(ROW)
    const resolved = await resolvePendingCredits({ store, now: NOW, authorizationUsed: async () => true })
    expect(resolved).toEqual([expect.objectContaining({ outcome: 'held' })])
    expect(store.pendingCredits[0]?.status).toBe('pending')
    expect(store.ledger).toHaveLength(0)
  })

  it('holds a settled row that cannot be credited, and leaves it open', async () => {
    const store = createMemoryBillingStore()
    await store.recordPendingCredit(ROW)
    await store.markPendingSettled({ key: KEY, transactionHash: TRANSACTION })
    const failing: BillingStore = {
      ...store,
      creditSettledPayment: vi.fn(async () => {
        throw new Error('creditSettledPayment refused')
      }),
    }
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const resolved = await resolvePendingCredits({ store: failing, now: NOW, authorizationUsed: NEVER_USED })
    logged.mockRestore()
    expect(resolved).toEqual([expect.objectContaining({ outcome: 'held' })])
    expect(store.pendingCredits[0]?.status).toBe('settled')
  })
})
