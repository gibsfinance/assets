import { describe, expect, it } from 'vitest'
import type { Chain } from 'viem'
import { createChainReader } from './chain-reader'

const chain = { id: 1, rpcUrls: { default: { http: ['https://rpc.example'] } } } as unknown as Chain
const request = { address: `0x${'2'.repeat(40)}` as const, abi: [], functionName: 'tokenURI', args: [] }

describe('chain reader and the request deadline', () => {
  it('answers unavailable at once when the deadline has already passed', async () => {
    const controller = new AbortController()
    controller.abort()
    const reader = createChainReader({ chain, timeoutMs: 5000, gasCap: 1n, read: () => new Promise(() => {}) })
    expect(await reader(request, { deadline: controller.signal })).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('answers unavailable when the deadline passes during a read that never answers', async () => {
    const controller = new AbortController()
    const reader = createChainReader({ chain, timeoutMs: 5000, gasCap: 1n, read: () => new Promise(() => {}) })
    const outcome = reader(request, { deadline: controller.signal })
    controller.abort()
    expect(await outcome).toEqual({ ok: false, reason: 'unavailable' })
  })
})
