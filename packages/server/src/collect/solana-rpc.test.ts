import { describe, expect, it, vi } from 'vitest'
import {
  MAXIMUM_ACCOUNTS_PER_CALL,
  MAXIMUM_RETRIES,
  RATE_LIMIT_WAIT_MILLISECONDS,
  SERVER_ERROR_WAIT_STEP_MILLISECONDS,
  createSolanaRpc,
} from './solana-rpc'

const RPC_URL = 'https://rpc.example/secret-path'
const INTERVAL = 250
const signal = new AbortController().signal

const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers })

/** An JSON-RPC that answers every call with one null account per address it was asked for. */
const answerEveryCall = (): ReturnType<typeof vi.fn> =>
  vi.fn(async (_url: string, init: RequestInit) => {
    const params = JSON.parse(String(init.body)).params[0] as unknown[]
    return jsonResponse({ jsonrpc: '2.0', id: 1, result: { value: params.map(() => null) } })
  })

const build = (fetchImplementation: ReturnType<typeof vi.fn>, log = vi.fn()) => {
  const wait = vi.fn(async () => {})
  const rpc = createSolanaRpc({
    rpcUrl: RPC_URL,
    intervalMilliseconds: INTERVAL,
    fetchImplementation: fetchImplementation as unknown as typeof fetch,
    wait,
    log,
  })
  return { rpc, wait, log }
}

describe('createSolanaRpc.getMultipleAccounts', () => {
  it('sends one getMultipleAccounts call with the addresses and encoding, after the spacing', async () => {
    const fetchImplementation = vi.fn(async () =>
      jsonResponse({ result: { value: [null, { data: ['AAAA', 'base64'] }] } }),
    )
    const { rpc, wait } = build(fetchImplementation)

    const accounts = await rpc.getMultipleAccounts(['a', 'b'], 'base64', signal)

    expect(accounts).toEqual([null, { data: ['AAAA', 'base64'] }])
    expect(fetchImplementation).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImplementation.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(RPC_URL)
    expect(JSON.parse(String(init.body))).toEqual({
      jsonrpc: '2.0',
      id: 1,
      method: 'getMultipleAccounts',
      params: [['a', 'b'], { encoding: 'base64' }],
    })
    expect(wait).toHaveBeenCalledWith(INTERVAL, signal)
  })

  it('splits more addresses than one call allows into several calls, in order', async () => {
    const fetchImplementation = answerEveryCall()
    const { rpc } = build(fetchImplementation)
    const addresses = Array.from({ length: MAXIMUM_ACCOUNTS_PER_CALL * 2 + 1 }, (_, index) => `address-${index}`)

    const accounts = await rpc.getMultipleAccounts(addresses, 'jsonParsed', signal)

    expect(accounts).toHaveLength(addresses.length)
    expect(fetchImplementation).toHaveBeenCalledTimes(3)
    const lastBody = JSON.parse(String((fetchImplementation.mock.calls[2] as unknown as [string, RequestInit])[1].body))
    expect(lastBody.params[0]).toEqual(addresses.slice(MAXIMUM_ACCOUNTS_PER_CALL * 2))
  })

  it('makes no call for an empty list', async () => {
    const fetchImplementation = answerEveryCall()
    const { rpc } = build(fetchImplementation)
    expect(await rpc.getMultipleAccounts([], 'jsonParsed', signal)).toEqual([])
    expect(fetchImplementation).not.toHaveBeenCalled()
  })

  it('waits the retry-after the server names after a 429, and logs the retry', async () => {
    const fetchImplementation = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({}, 429, { 'retry-after': '2' }))
      .mockResolvedValueOnce(jsonResponse({ result: { value: [null] } }))
    const { rpc, wait, log } = build(fetchImplementation)

    await rpc.getMultipleAccounts(['a'], 'jsonParsed', signal)

    expect(wait).toHaveBeenCalledWith(2_000, signal)
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('waits a minute after a 429 that names no retry-after', async () => {
    const fetchImplementation = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({}, 429))
      .mockResolvedValueOnce(jsonResponse({ result: { value: [null] } }))
    const { rpc, wait } = build(fetchImplementation)

    await rpc.getMultipleAccounts(['a'], 'jsonParsed', signal)

    expect(wait).toHaveBeenCalledWith(RATE_LIMIT_WAIT_MILLISECONDS, signal)
  })

  it('retries a server error with a wait that grows each time, using the default log', async () => {
    const fetchImplementation = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({}, 503))
      .mockResolvedValueOnce(jsonResponse({}, 500))
      .mockResolvedValueOnce(jsonResponse({ result: { value: [null] } }))
    const wait = vi.fn(async () => {})
    const rpc = createSolanaRpc({
      rpcUrl: RPC_URL,
      intervalMilliseconds: INTERVAL,
      fetchImplementation: fetchImplementation as unknown as typeof fetch,
      wait,
    })

    await rpc.getMultipleAccounts(['a'], 'jsonParsed', signal)

    expect(wait).toHaveBeenCalledWith(SERVER_ERROR_WAIT_STEP_MILLISECONDS, signal)
    expect(wait).toHaveBeenCalledWith(SERVER_ERROR_WAIT_STEP_MILLISECONDS * 2, signal)
  })

  it('retries a dropped connection', async () => {
    const fetchImplementation = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(jsonResponse({ result: { value: [null] } }))
    const { rpc, wait } = build(fetchImplementation)

    await rpc.getMultipleAccounts(['a'], 'jsonParsed', signal)

    expect(wait).toHaveBeenCalledWith(SERVER_ERROR_WAIT_STEP_MILLISECONDS, signal)
  })

  it('rethrows a dropped connection once the signal has aborted', async () => {
    const aborted = new AbortController()
    aborted.abort()
    const failure = new TypeError('aborted')
    const { rpc } = build(vi.fn().mockRejectedValue(failure))

    await expect(rpc.getMultipleAccounts(['a'], 'jsonParsed', aborted.signal)).rejects.toBe(failure)
  })

  it('gives up after the maximum number of retries', async () => {
    const { rpc, wait } = build(vi.fn(async () => jsonResponse({}, 502)))

    await expect(rpc.getMultipleAccounts(['a'], 'jsonParsed', signal)).rejects.toThrow(
      `gave up after ${MAXIMUM_RETRIES} retries: the endpoint answered 502`,
    )
    expect(wait).toHaveBeenCalledTimes(MAXIMUM_RETRIES * 2 + 1)
  })

  it('fails at once on a client error, without naming the address', async () => {
    const { rpc } = build(vi.fn(async () => jsonResponse({}, 400)))

    const failure = rpc.getMultipleAccounts(['a'], 'jsonParsed', signal)
    await expect(failure).rejects.toThrow('Solana JSON-RPC answered 400')
    await expect(failure).rejects.not.toThrow(RPC_URL)
  })

  it('fails on an error answer from the endpoint', async () => {
    const { rpc } = build(vi.fn(async () => jsonResponse({ error: { message: 'method not found' } })))

    await expect(rpc.getMultipleAccounts(['a'], 'jsonParsed', signal)).rejects.toThrow(
      'Solana JSON-RPC refused the call: method not found',
    )
  })

  it('fails when the answer does not hold one account per address', async () => {
    const missing = build(vi.fn(async () => jsonResponse({ result: {} })))
    await expect(missing.rpc.getMultipleAccounts(['a'], 'jsonParsed', signal)).rejects.toThrow(
      'without one account per address',
    )

    const short = build(vi.fn(async () => jsonResponse({ result: { value: [] } })))
    await expect(short.rpc.getMultipleAccounts(['a'], 'jsonParsed', signal)).rejects.toThrow(
      'without one account per address',
    )
  })
})
