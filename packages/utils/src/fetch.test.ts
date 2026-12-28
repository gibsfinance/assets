import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  responseToBuffer,
  urlToPossibleLocations,
  retry,
  cacheResult,
  limitByTime,
  limitBy,
  cancelAllRequests,
  getLimiter,
  fetch as iterativeFetch,
  gatewayScores,
} from './fetch'
import { createGatewayScoreStore, GATEWAY_FIRST_PAUSE_MS, GATEWAY_REFUSALS_BEFORE_PAUSE } from './gateway-score'

describe('responseToBuffer', () => {
  it('returns buffer from successful response', async () => {
    const body = 'hello world'
    const res = new Response(body, { status: 200 })
    const buf = await responseToBuffer(res)
    expect(buf).not.toBeNull()
    expect(buf!.toString()).toBe('hello world')
  })

  it('returns null for non-ok response', async () => {
    const res = new Response('error', { status: 404 })
    const buf = await responseToBuffer(res)
    expect(buf).toBeNull()
  })

  it('throws if response body contains "window" (redirect detection)', async () => {
    const res = new Response('<html><script>window.location</script></html>', { status: 200 })
    await expect(responseToBuffer(res)).rejects.toThrow('redirected')
  })
})

describe('urlToPossibleLocations', () => {
  it('returns single URL for http URLs', () => {
    const urls = urlToPossibleLocations('https://example.com/image.png', [])
    expect(urls).toHaveLength(1)
    expect(urls[0].toString()).toBe('https://example.com/image.png')
  })

  it('expands IPFS URLs to all provided domains', () => {
    const ipfsDomains = ['https://ipfs.io/ipfs/', 'https://cloudflare-ipfs.com/ipfs/']
    const urls = urlToPossibleLocations('ipfs://QmHash123/image.png', ipfsDomains)
    expect(urls).toHaveLength(2)
    expect(urls[0].toString()).toContain('ipfs.io')
    expect(urls[1].toString()).toContain('cloudflare-ipfs.com')
  })

  it('throws for non-http protocols', () => {
    expect(() => urlToPossibleLocations('ftp://example.com/file', [])).toThrow('unrecognized protocol')
  })

  describe('a url on a retired public gateway', () => {
    const working = ['https://ipfs.filebase.io/ipfs/', 'https://gateway.pinata.cloud/ipfs/']

    it('is fetched through the working gateways first, keeping the named one last', () => {
      const urls = urlToPossibleLocations(
        'https://ipfs.io/ipfs/QmUmN7Be3LLHiEwcVZDm6WsPjcTddWsc6C7hrLCmPzsanv?filename=list.json',
        working,
      )
      expect(urls.map(String)).toEqual([
        'https://ipfs.filebase.io/ipfs/QmUmN7Be3LLHiEwcVZDm6WsPjcTddWsc6C7hrLCmPzsanv',
        'https://gateway.pinata.cloud/ipfs/QmUmN7Be3LLHiEwcVZDm6WsPjcTddWsc6C7hrLCmPzsanv',
        'https://ipfs.io/ipfs/QmUmN7Be3LLHiEwcVZDm6WsPjcTddWsc6C7hrLCmPzsanv?filename=list.json',
      ])
    })

    it('keeps the path inside the content and the case of a version 0 identifier', () => {
      const urls = urlToPossibleLocations('https://cloudflare-ipfs.com/ipfs/QmAbCdEf/logos/token.png', working)
      expect(urls[0].toString()).toBe('https://ipfs.filebase.io/ipfs/QmAbCdEf/logos/token.png')
    })

    it('understands the subdomain form', () => {
      const urls = urlToPossibleLocations(
        'https://bafybeic7plpklz22npnw2jejsoxdm2ssrn3mdxtg2ltdhmxgecq74vqpvm.ipfs.inbrowser.link/?filename=x.json',
        working,
      )
      expect(urls[0].toString()).toBe(
        'https://ipfs.filebase.io/ipfs/bafybeic7plpklz22npnw2jejsoxdm2ssrn3mdxtg2ltdhmxgecq74vqpvm',
      )
      expect(urls).toHaveLength(3)
    })

    it('keeps the path inside the content in the subdomain form', () => {
      const urls = urlToPossibleLocations('https://bafyabc.ipfs.dweb.link/images/logo.svg', working)
      expect(urls[0].toString()).toBe('https://ipfs.filebase.io/ipfs/bafyabc/images/logo.svg')
    })

    it('leaves the subdomain form on a working gateway alone', () => {
      const url = 'https://bafyabc.ipfs.example.org/logo.png'
      expect(urlToPossibleLocations(url, working).map(String)).toEqual([url])
    })

    it('leaves working gateways and ordinary hosts alone', () => {
      for (const url of [
        'https://gateway.pinata.cloud/ipfs/QmX',
        'https://example.com/ipfs/QmX',
        'https://ipfs.io/not-ipfs/QmX',
      ]) {
        expect(urlToPossibleLocations(url, working).map(String)).toEqual([url])
      }
    })

    it('is fetched as named when no gateways are configured', () => {
      expect(urlToPossibleLocations('https://ipfs.io/ipfs/QmX', []).map(String)).toEqual(['https://ipfs.io/ipfs/QmX'])
    })
  })

  it('handles URL objects as input', () => {
    const url = new URL('https://example.com/path')
    const urls = urlToPossibleLocations(url, [])
    expect(urls).toHaveLength(1)
    expect(urls[0].toString()).toBe('https://example.com/path')
  })
})

describe('retry', () => {
  it('returns result on first success', async () => {
    const fn = vi.fn().mockResolvedValue('ok')
    const result = await retry(fn, { attempts: 3, delay: 10 })
    expect(result).toBe('ok')
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('retries on failure then succeeds', async () => {
    const fn = vi.fn().mockRejectedValueOnce(new Error('fail 1')).mockResolvedValue('ok')
    const result = await retry(fn, { attempts: 3, delay: 10 })
    expect(result).toBe('ok')
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('throws after all attempts exhausted', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('always fails'))
    await expect(retry(fn, { attempts: 2, delay: 10 })).rejects.toThrow('always fails')
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('aborts immediately when signal is aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const fn = vi.fn().mockResolvedValue('ok')
    await expect(retry(fn, { signal: controller.signal })).rejects.toThrow('aborted')
    expect(fn).not.toHaveBeenCalled()
  })

  it('throws aborted when signal is aborted between attempts (line 49 guard)', async () => {
    const controller = new AbortController()
    const fn = vi.fn(async () => {
      // Abort the signal during fn execution so the post-attempt guard fires
      controller.abort()
      throw new Error('fail')
    })

    await expect(retry(fn, { attempts: 3, delay: 10, signal: controller.signal })).rejects.toThrow('aborted')

    // Only one attempt ran — the between-attempts abort check cut the loop short
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('abort during retry delay resolves the delay early and throws aborted', async () => {
    vi.useFakeTimers()
    try {
      const controller = new AbortController()
      const fn = vi.fn().mockRejectedValue(new Error('fail'))

      // attempts:3, delay:60_000 — first attempt fails, then we abort mid-delay.
      // Attach a rejection handler immediately so the promise is never "unhandled"
      // while fake-timer advancement flushes it.
      const promise = retry(fn, { attempts: 3, delay: 60_000, signal: controller.signal })
      const settled = promise.then(
        (v) => ({ status: 'fulfilled', value: v }),
        (e: unknown) => ({ status: 'rejected', reason: e }),
      )

      // Drain microtasks so the first fn() rejection is processed and the
      // 60-second delay timer is registered
      await vi.advanceTimersByTimeAsync(0)

      // Abort while the timer is still pending: the abort listener fires,
      // clears the timer, and resolves the delay promise early
      controller.abort()

      // Flush remaining microtasks/timers so the loop re-enters, hits the
      // signal.aborted guard, and rejects the outer promise
      await vi.runAllTimersAsync()

      const result = await settled
      expect(result.status).toBe('rejected')
      expect((result as { status: 'rejected'; reason: Error }).reason.message).toBe('aborted')
      // Only the first attempt ran; the abort cut off the retry cycle
      expect(fn).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('cacheResult', () => {
  it('returns cached result within TTL using the real clock (default now)', async () => {
    // No clock is injected here, so this exercises the default `now = Date.now`
    // parameter. Both calls happen back-to-back, well inside any duration, so
    // the assertion holds regardless of how fast the real clock ticks.
    let calls = 0
    const worker = async () => ++calls
    const cached = cacheResult(worker, 1000)

    const first = await cached()
    const second = await cached()
    expect(first).toBe(1)
    expect(second).toBe(1) // same cached result
    expect(calls).toBe(1)
  })

  it('returns the memoized value while inside the window (injected clock)', async () => {
    let calls = 0
    let currentTime = 1_000_000
    const worker = async () => ++calls
    const cached = cacheResult(worker, 1000, { now: () => currentTime })

    const first = await cached()
    currentTime += 500 // still inside the one-second window
    const second = await cached()

    expect(first).toBe(1)
    expect(second).toBe(1)
    expect(calls).toBe(1)
  })

  it('re-runs the worker once the window has fully elapsed (injected clock)', async () => {
    let calls = 0
    let currentTime = 1_000_000
    const worker = async () => ++calls
    const cached = cacheResult(worker, 1000, { now: () => currentTime })

    expect(await cached()).toBe(1)
    currentTime += 1000 // exactly `duration` later — see the boundary test below
    expect(await cached()).toBe(2)
    expect(calls).toBe(2)
  })

  it('treats the boundary as stale, matching the strict "greater than" comparison', async () => {
    // The freshness check reads `timestamp > now() - duration`, a strict
    // inequality. At exactly `duration` elapsed the cache reads as stale (the
    // test above), so one millisecond earlier must still read as fresh — this
    // pins that boundary rather than changing it.
    let calls = 0
    let currentTime = 1_000_000
    const worker = async () => ++calls
    const cached = cacheResult(worker, 1000, { now: () => currentTime })

    expect(await cached()).toBe(1)
    currentTime += 999
    expect(await cached()).toBe(1)
    expect(calls).toBe(1)
  })

  it('reset forces the next call to re-run the worker inside the live window', async () => {
    let calls = 0
    const worker = async () => ++calls
    // A one-hour window, so nothing expires on its own during this test — the only
    // thing that can produce a second call is reset(). This is the property an
    // administrative refresh depends on: proving a deploy took effect without
    // waiting out the time-to-live or restarting the process.
    const cached = cacheResult(worker, 1000 * 60 * 60)

    expect(await cached()).toBe(1)
    expect(await cached()).toBe(1)

    cached.reset()

    expect(await cached()).toBe(2)
    expect(calls).toBe(2)
  })

  it('reset before the first call is a no-op and does not double-run the worker', async () => {
    let calls = 0
    const worker = async () => ++calls
    const cached = cacheResult(worker, 1000 * 60 * 60)

    // Refresh requests can arrive before anything has been cached (a cold process).
    // Clearing an empty cache must not throw, and must not itself trigger the
    // worker — otherwise a refresh would cost two builds instead of one.
    expect(() => cached.reset()).not.toThrow()
    expect(calls).toBe(0)

    expect(await cached()).toBe(1)
    expect(calls).toBe(1)
  })
})

describe('limitByTime', () => {
  it('enforces a minimum delay between calls using the real clock (default now and wait)', async () => {
    // No options are injected here, so this exercises the default `now = Date.now`
    // and `wait = waitRealTime` parameters against the real clock and a real timer.
    const limiter = limitByTime(50)
    const start = Date.now()
    await limiter()
    await limiter()
    const elapsed = Date.now() - start
    expect(elapsed).toBeGreaterThanOrEqual(45) // ~50ms with timing tolerance
  })

  it('allows an immediate first call with no prior spacing to enforce', async () => {
    let currentTime = 5_000
    const waitCalls: number[] = []
    const limiter = limitByTime(1000, {
      now: () => currentTime,
      wait: async (duration) => {
        waitCalls.push(duration)
      },
    })

    await limiter()

    // Nothing was throttled — `last` starts at zero, so the first call is
    // always ahead of any window and must not request a pause.
    expect(waitCalls).toEqual([])
  })

  it('requests a pause sized to the time still remaining in the window (injected clock and wait)', async () => {
    // The clock and the pause are both injected, so this proves the spacing
    // arithmetic itself — the requested duration — without waiting out real
    // milliseconds or reaching into global fake timers.
    let currentTime = 10_000
    const waitCalls: number[] = []
    const limiter = limitByTime(100, {
      now: () => currentTime,
      wait: async (duration) => {
        waitCalls.push(duration)
        currentTime += duration // the injected pause is the only thing that advances time
      },
    })

    await limiter()
    currentTime += 30 // only 30ms of the 100ms window has passed
    await limiter()

    expect(waitCalls).toEqual([70]) // 100ms window minus the 30ms already elapsed
  })

  it('does not request a pause once enough time has passed on its own', async () => {
    let currentTime = 20_000
    const waitCalls: number[] = []
    const limiter = limitByTime(100, {
      now: () => currentTime,
      wait: async (duration) => {
        waitCalls.push(duration)
      },
    })

    await limiter()
    currentTime += 150 // more than the 100ms window has elapsed
    await limiter()

    expect(waitCalls).toEqual([])
  })
})

describe('limitBy', () => {
  it('returns a callable promise-limit function', () => {
    const limiter = limitBy('test-key-a')
    expect(typeof limiter).toBe('function')
  })

  it('returns the same limiter instance for the same key (memoized)', () => {
    const first = limitBy('test-key-b')
    const second = limitBy('test-key-b')
    expect(first).toBe(second)
  })

  it('returns different limiter instances for different keys', () => {
    const a = limitBy('test-key-c')
    const b = limitBy('test-key-d')
    expect(a).not.toBe(b)
  })

  it('executes a task through the limiter', async () => {
    const limiter = limitBy<string>('test-key-e')
    const result = await limiter(() => Promise.resolve('hello'))
    expect(result).toBe('hello')
  })

  it('respects a custom concurrency count', async () => {
    const limiter = limitBy<number>('test-key-f', 1)
    let concurrent = 0
    let maxConcurrent = 0
    const task = () =>
      new Promise<number>((resolve) => {
        concurrent++
        maxConcurrent = Math.max(maxConcurrent, concurrent)
        setTimeout(() => {
          concurrent--
          resolve(concurrent)
        }, 10)
      })
    await Promise.all([limiter(task), limiter(task)])
    expect(maxConcurrent).toBe(1)
  })
})

describe('cancelAllRequests', () => {
  it('runs without throwing when no controllers are registered', () => {
    expect(() => cancelAllRequests()).not.toThrow()
  })

  it('is idempotent — calling multiple times does not throw', () => {
    expect(() => {
      cancelAllRequests()
      cancelAllRequests()
    }).not.toThrow()
  })
})

describe('getLimiter', () => {
  it('returns a callable promise-limit function', () => {
    const url = new URL('https://example.com/path')
    const limiter = getLimiter(url)
    expect(typeof limiter).toBe('function')
  })

  it('returns the same limiter for URLs with the same host', () => {
    const a = getLimiter(new URL('https://example.com/foo'))
    const b = getLimiter(new URL('https://example.com/bar'))
    expect(a).toBe(b)
  })

  it('returns different limiters for different hosts', () => {
    const a = getLimiter(new URL('https://alpha.example.com/'))
    const b = getLimiter(new URL('https://beta.example.com/'))
    expect(a).not.toBe(b)
  })

  it('executes a task through the host limiter', async () => {
    const url = new URL('https://limiter-test.example.com/')
    const limiter = getLimiter(url)
    const okResponse = new Response('ok', { status: 200 })
    const result = await limiter(() => Promise.resolve(okResponse))
    expect(result).toBe(okResponse)
  })
})

// ---------------------------------------------------------------------------
// fetch (iterativeIpfsCompatableFetch) tests
// ---------------------------------------------------------------------------

/** Build a minimal Response-like object that satisfies the fetch contract. */
const makeOkResponse = (body = 'ok'): Response => new Response(body, { status: 200 })

describe('fetch (iterativeIpfsCompatableFetch)', () => {
  beforeEach(() => {
    gatewayScores.replace({})
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('fetches a simple HTTP URL successfully', async () => {
    const mockResponse = makeOkResponse('hello')
    vi.mocked(global.fetch).mockResolvedValue(mockResponse)

    const response = await iterativeFetch('https://example.com/data')

    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(response).toBe(mockResponse)
  })

  it('expands an IPFS URL to multiple domain candidates and returns first success', async () => {
    const mockResponse = makeOkResponse('ipfs content')
    // First domain succeeds
    vi.mocked(global.fetch).mockResolvedValue(mockResponse)

    const ipfsDomains = ['https://ipfs.io/ipfs/', 'https://cloudflare-ipfs.com/ipfs/']
    const response = await iterativeFetch('ipfs://QmTestHash123', undefined, ipfsDomains)

    // Should only need one fetch call because the first domain succeeded
    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(response).toBe(mockResponse)
  })

  it('tries the next IPFS domain when the first fails', async () => {
    const mockResponse = makeOkResponse('second domain content')
    vi.mocked(global.fetch).mockRejectedValueOnce(new Error('first domain unavailable')).mockResolvedValue(mockResponse)

    const ipfsDomains = ['https://ipfs.io/ipfs/', 'https://cloudflare-ipfs.com/ipfs/']
    const response = await iterativeFetch('ipfs://QmTestHash456', undefined, ipfsDomains)

    expect(global.fetch).toHaveBeenCalledTimes(2)
    expect(response).toBe(mockResponse)
  })

  it('tries the next IPFS domain when the first answers 429, as ipfs.io does for servers', async () => {
    const served = makeOkResponse('served by the second gateway')
    vi.mocked(global.fetch)
      .mockResolvedValueOnce(new Response('switching to a service worker gateway', { status: 429 }))
      .mockResolvedValue(served)

    const response = await iterativeFetch('ipfs://QmGateway429', undefined, [
      'https://a.example/ipfs/',
      'https://b.example/ipfs/',
    ])

    expect(global.fetch).toHaveBeenCalledTimes(2)
    expect(vi.mocked(global.fetch).mock.calls[1]?.[0].toString()).toBe('https://b.example/ipfs/QmGateway429')
    expect(response).toBe(served)
  })

  it('hands back the last refusal when no gateway serves the content, so the caller sees a status', async () => {
    const last = new Response('forbidden', { status: 403 })
    vi.mocked(global.fetch)
      .mockRejectedValueOnce(new Error('first failed'))
      .mockResolvedValueOnce(new Response('busy', { status: 429 }))
      .mockResolvedValueOnce(last)

    const response = await iterativeFetch('ipfs://QmAllRefuse', undefined, [
      'https://a.example/ipfs/',
      'https://b.example/ipfs/',
      'https://c.example/ipfs/',
    ])

    expect(response).toBe(last)
  })

  it('returns a refusal from a plain HTTP address unchanged', async () => {
    const missing = new Response('nope', { status: 404 })
    vi.mocked(global.fetch).mockResolvedValue(missing)

    expect(await iterativeFetch('https://example.com/missing')).toBe(missing)
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  it('throws the last error when all URL candidates fail', async () => {
    vi.mocked(global.fetch)
      .mockRejectedValueOnce(new Error('first failed'))
      .mockRejectedValueOnce(new Error('second failed'))

    const ipfsDomains = ['https://ipfs.io/ipfs/', 'https://cloudflare-ipfs.com/ipfs/']
    await expect(iterativeFetch('ipfs://QmTestHashFail', undefined, ipfsDomains)).rejects.toThrow('second failed')
  })

  it('respects an already-aborted signal and rejects without calling fetch', async () => {
    const controller = new AbortController()
    controller.abort()

    vi.mocked(global.fetch).mockResolvedValue(makeOkResponse())

    await expect(iterativeFetch('https://example.com/data', { signal: controller.signal })).rejects.toThrow()

    // fetch itself should not have been called — the abort check happens before the network call
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('rejects with AbortError when signal is already aborted at race construction (line 132)', async () => {
    const controller = new AbortController()
    controller.abort()

    vi.mocked(global.fetch).mockResolvedValue(makeOkResponse())

    // The synchronous `if (signal.aborted) return reject(...)` branch inside
    // the Promise.race constructor must fire, producing an AbortError with
    // name 'AbortError' and message 'Aborted'.
    const rejection = iterativeFetch('https://example.com/abort-race', { signal: controller.signal })

    await expect(rejection).rejects.toMatchObject({
      name: 'AbortError',
      message: 'Aborted',
    })

    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('rejects with AbortError when signal is aborted mid-flight (addEventListener path)', async () => {
    const controller = new AbortController()

    // Mock fetch to hang until its signal aborts
    vi.mocked(global.fetch).mockImplementation(
      (_url, options) =>
        new Promise((_, reject) => {
          const sig = (options as RequestInit | undefined)?.signal
          sig?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        }),
    )

    const promise = iterativeFetch('https://midflight-abort.example.com/data', {
      signal: controller.signal,
    })

    // Signal is NOT aborted yet — addEventListener on line 133 has been called.
    // Now abort to trigger the listener.
    controller.abort()

    await expect(promise).rejects.toMatchObject({
      name: 'AbortError',
      message: 'Aborted',
    })
  })

  it('uses per-host rate limiting (getLimiter) so concurrent calls to the same host are serialised', async () => {
    const responses = [makeOkResponse('first'), makeOkResponse('second')]
    let callIndex = 0
    vi.mocked(global.fetch).mockImplementation(async () => responses[callIndex++])

    const [r1, r2] = await Promise.all([
      iterativeFetch('https://ratelimit-test.example.com/a'),
      iterativeFetch('https://ratelimit-test.example.com/b'),
    ])

    expect(r1).toBe(responses[0])
    expect(r2).toBe(responses[1])
    expect(global.fetch).toHaveBeenCalledTimes(2)
  })
})

describe('fetch gateway scoring', () => {
  const FIRST = 'https://a.example/ipfs/'
  const SECOND = 'https://b.example/ipfs/'
  const FIRST_ORIGIN = 'https://a.example'
  let clockMs = 1_800_000_000_000

  /** A store whose clock the test moves by hand, so pauses end without waiting. */
  const storeWithClock = () => createGatewayScoreStore({ now: () => clockMs })

  /** The address each call to fetch was made to, in order. */
  const calledUrls = () => vi.mocked(global.fetch).mock.calls.map((call) => call[0].toString())

  /**
   * Makes the first gateway the preferred one by serving one request from it at no cost, then
   * lets the test make it fail. The second gateway answers after 100 ms, so the first stays ahead.
   */
  const preferFirstThenFail = async (store: ReturnType<typeof storeWithClock>, failure: () => Promise<Response>) => {
    let firstHealthy = true
    vi.mocked(global.fetch).mockImplementation(async (input) => {
      if (input.toString().startsWith(FIRST)) return firstHealthy ? makeOkResponse('first') : failure()
      clockMs += 100
      return makeOkResponse('second')
    })
    await iterativeFetch('ipfs://QmWarmUp', undefined, [FIRST, SECOND], store)
    firstHealthy = false
  }

  beforeEach(() => {
    clockMs = 1_800_000_000_000
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('stops asking a gateway after the refusal limit, until its pause ends', async () => {
    const store = storeWithClock()
    await preferFirstThenFail(store, async () => new Response('busy', { status: 429 }))
    for (let request = 0; request < GATEWAY_REFUSALS_BEFORE_PAUSE; request += 1) {
      await iterativeFetch(`ipfs://QmRefuse${request}`, undefined, [FIRST, SECOND], store)
    }
    expect(store.snapshot()[FIRST_ORIGIN]).toMatchObject({
      refusalsInRow: GATEWAY_REFUSALS_BEFORE_PAUSE,
      pauseMs: GATEWAY_FIRST_PAUSE_MS,
    })

    vi.mocked(global.fetch).mockClear()
    await iterativeFetch('ipfs://QmSkipped', undefined, [FIRST, SECOND], store)
    expect(calledUrls()).toEqual([`${SECOND}QmSkipped`])

    clockMs += GATEWAY_FIRST_PAUSE_MS
    vi.mocked(global.fetch).mockClear()
    await iterativeFetch('ipfs://QmTrial', undefined, [FIRST, SECOND], store)
    expect(calledUrls()[0]).toBe(`${FIRST}QmTrial`)
  })

  it('never counts a 404 against a gateway, so it keeps its place first', async () => {
    const store = storeWithClock()
    await preferFirstThenFail(store, async () => new Response('missing', { status: 404 }))
    for (let request = 0; request < GATEWAY_REFUSALS_BEFORE_PAUSE * 3; request += 1) {
      await iterativeFetch(`ipfs://QmMissing${request}`, undefined, [FIRST, SECOND], store)
    }
    expect(store.snapshot()[FIRST_ORIGIN]).toMatchObject({ refusalsInRow: 0, refusedCount: 0, pausedUntilMs: 0 })

    vi.mocked(global.fetch).mockClear()
    await iterativeFetch('ipfs://QmAfterMisses', undefined, [FIRST, SECOND], store)
    expect(calledUrls()[0]).toBe(`${FIRST}QmAfterMisses`)
  })

  it('counts connection failures against a gateway', async () => {
    const store = storeWithClock()
    await preferFirstThenFail(store, async () => {
      throw new TypeError('fetch failed')
    })
    for (let request = 0; request < GATEWAY_REFUSALS_BEFORE_PAUSE; request += 1) {
      await iterativeFetch(`ipfs://QmDown${request}`, undefined, [FIRST, SECOND], store)
    }
    vi.mocked(global.fetch).mockClear()
    await iterativeFetch('ipfs://QmNext', undefined, [FIRST, SECOND], store)
    expect(calledUrls()).toEqual([`${SECOND}QmNext`])
  })

  it('does not count an abandoned request against any gateway', async () => {
    const store = storeWithClock()
    const controller = new AbortController()
    controller.abort()
    for (let request = 0; request < GATEWAY_REFUSALS_BEFORE_PAUSE * 2; request += 1) {
      await expect(
        iterativeFetch(`ipfs://QmAbandoned${request}`, { signal: controller.signal }, [FIRST, SECOND], store),
      ).rejects.toThrow()
    }
    expect(store.snapshot()).toEqual({})
  })

  it('tries a retired public address after the configured gateways', async () => {
    const store = storeWithClock()
    vi.mocked(global.fetch).mockResolvedValue(makeOkResponse('served'))
    await iterativeFetch('https://ipfs.io/ipfs/QmRetired/a.png', undefined, [FIRST], store)
    expect(calledUrls()).toEqual([`${FIRST}QmRetired/a.png`])
  })

  it('leaves a plain address out of the table', async () => {
    const store = storeWithClock()
    vi.mocked(global.fetch).mockResolvedValue(new Response('missing', { status: 404 }))
    await iterativeFetch('https://plain.example/logo.png', undefined, [FIRST], store)
    await iterativeFetch('https://plain.example/logo.png', undefined, [], store)
    expect(store.snapshot()).toEqual({})
  })

  it('never scores a retired host, which can name the file in its host name', async () => {
    const store = storeWithClock()
    vi.mocked(global.fetch).mockImplementation(async (input) =>
      input.toString().startsWith(FIRST) ? new Response('busy', { status: 503 }) : makeOkResponse('served'),
    )
    await iterativeFetch('https://ipfs.io/ipfs/QmRetired/a.png', undefined, [FIRST], store)
    expect(calledUrls()).toEqual([`${FIRST}QmRetired/a.png`, 'https://ipfs.io/ipfs/QmRetired/a.png'])
    expect(Object.keys(store.snapshot())).toEqual([FIRST_ORIGIN])
  })

  it('never counts a 504 for one file against a gateway', async () => {
    const store = storeWithClock()
    await preferFirstThenFail(store, async () => new Response('timed out finding the file', { status: 504 }))
    for (let request = 0; request < GATEWAY_REFUSALS_BEFORE_PAUSE * 2; request += 1) {
      await iterativeFetch(`ipfs://QmDead${request}`, undefined, [FIRST, SECOND], store)
    }
    expect(store.snapshot()[FIRST_ORIGIN]).toMatchObject({ refusalsInRow: 0, pausedUntilMs: 0 })
  })

  it('still asks a paused gateway, last, when no other one serves the file', async () => {
    const store = storeWithClock()
    await preferFirstThenFail(store, async () => new Response('busy', { status: 429 }))
    for (let request = 0; request < GATEWAY_REFUSALS_BEFORE_PAUSE; request += 1) {
      await iterativeFetch(`ipfs://QmRefuse${request}`, undefined, [FIRST, SECOND], store)
    }
    vi.mocked(global.fetch).mockReset()
    vi.mocked(global.fetch).mockImplementation(async (input) =>
      input.toString().startsWith(FIRST)
        ? makeOkResponse('only the first holds it')
        : new Response('missing', { status: 404 }),
    )
    const response = await iterativeFetch('ipfs://QmOnlyFirst', undefined, [FIRST, SECOND], store)
    expect(calledUrls()).toEqual([`${SECOND}QmOnlyFirst`, `${FIRST}QmOnlyFirst`])
    expect(response.ok).toBe(true)
  })

  it('records the time a served answer took', async () => {
    const store = storeWithClock()
    vi.mocked(global.fetch).mockImplementation(async () => {
      clockMs += 250
      return makeOkResponse('served')
    })
    await iterativeFetch('ipfs://QmTimed', undefined, [FIRST], store)
    expect(store.snapshot()[FIRST_ORIGIN]).toMatchObject({ servedCount: 1, averageMs: 250 })
  })
})
