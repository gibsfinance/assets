import { afterEach, describe, expect, it, vi } from 'vitest'
import { createGatewayScoreStore } from './gateway-score'
import { fetch as gatewayFetch } from './fetch'

const GATEWAYS = ['https://first.example/ipfs/', 'https://second.example/ipfs/']
const CID = 'bafytest'

/**
 * Stub the global fetch. Each origin answers 200 after its delay, or never answers and ends when its signal aborts.
 */
const stubGateways = (delays: Record<string, number>, statuses: Record<string, number> = {}) => {
  const calls: string[] = []
  vi.stubGlobal(
    'fetch',
    (input: string | URL, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const url = new URL(String(input))
        calls.push(url.origin)
        const delay = delays[url.origin] ?? 0
        const timer = setTimeout(() => resolve(new Response('file', { status: statuses[url.origin] ?? 200 })), delay)
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          reject(new DOMException('Aborted', 'AbortError'))
        })
      }),
  )
  return calls
}

afterEach(() => vi.unstubAllGlobals())

describe('gateway attempt window', () => {
  it('moves on to the next gateway when the first is slower than its window', async () => {
    const calls = stubGateways({ 'https://first.example': 10_000 })
    const response = await gatewayFetch(`ipfs://${CID}`, {}, GATEWAYS, createGatewayScoreStore(), 20)
    expect(response.status).toBe(200)
    expect(calls).toEqual(['https://first.example', 'https://second.example'])
  })

  it('keeps the caller signal in force across the windows', async () => {
    stubGateways({ 'https://first.example': 10_000, 'https://second.example': 10_000 })
    const controller = new AbortController()
    const started = gatewayFetch(
      `ipfs://${CID}`,
      { signal: controller.signal },
      GATEWAYS,
      createGatewayScoreStore(),
      20,
    )
    controller.abort()
    await expect(started).rejects.toThrow()
  })

  it('does not window the last gateway, so a slow last answer still arrives', async () => {
    const calls = stubGateways({ 'https://second.example': 60 }, { 'https://first.example': 429 })
    const response = await gatewayFetch(`ipfs://${CID}`, {}, GATEWAYS, createGatewayScoreStore(), 20)
    expect(response.status).toBe(200)
    expect(calls).toEqual(['https://first.example', 'https://second.example'])
  })

  it('does not window a plain address, which has one place', async () => {
    stubGateways({ 'https://plain.example': 60 })
    const response = await gatewayFetch(
      'https://plain.example/file.json',
      { signal: AbortSignal.timeout(5000) },
      [],
      createGatewayScoreStore(),
      20,
    )
    expect(response.status).toBe(200)
  })
})
