import { describe, expect, it, vi } from 'vitest'
import { ContractFunctionRevertedError, type Chain } from 'viem'
import type { readContract } from 'viem/actions'
import { createChainReader } from './chain-reader'

const chainWith = (http: string[]): Chain =>
  ({
    id: 1,
    name: 'test',
    nativeCurrency: { name: 'E', symbol: 'E', decimals: 18 },
    rpcUrls: { default: { http } },
  }) as unknown as Chain

const request = { address: '0x0000000000000000000000000000000000000001' as const, abi: [], functionName: 'f', args: [] }

describe('createChainReader', () => {
  it('returns the value and passes the gas cap to the call', async () => {
    const read = vi.fn(async (_client: unknown, _request: unknown) => 'value')
    const reader = createChainReader({
      chain: chainWith(['https://rpc.example/key']),
      timeoutMs: 10,
      gasCap: 5n,
      read: read as unknown as typeof readContract,
    })
    expect(await reader(request)).toEqual({ ok: true, value: 'value' })
    expect(read.mock.calls[0]?.[1]).toMatchObject({ gas: 5n, functionName: 'f' })
  })

  it('reports a revert as reverted', async () => {
    const read = async () => {
      throw new ContractFunctionRevertedError({ abi: [], functionName: 'f' })
    }
    const reader = createChainReader({ chain: chainWith(['https://rpc.example']), timeoutMs: 10, gasCap: 5n, read })
    expect(await reader(request)).toEqual({ ok: false, reason: 'reverted' })
  })

  it('reports any other failure as unavailable and does not keep the RPC address in its outcome', async () => {
    const read = async () => {
      throw new Error('request to https://rpc.example/secret-key failed')
    }
    const reader = createChainReader({
      chain: chainWith(['https://rpc.example/secret-key']),
      timeoutMs: 10,
      gasCap: 5n,
      read,
    })
    const outcome = await reader(request)
    expect(outcome).toEqual({ ok: false, reason: 'unavailable' })
    expect(JSON.stringify(outcome)).not.toContain('secret-key')
  })

  it('reports unavailable without any RPC address configured', async () => {
    const reader = createChainReader({ chain: chainWith([]), timeoutMs: 10, gasCap: 5n })
    expect(await reader(request)).toEqual({ ok: false, reason: 'unavailable' })
  })
})
