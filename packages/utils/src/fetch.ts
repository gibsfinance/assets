import _ from 'lodash'

import * as utils from './'
import promiseLimit from 'promise-limit'
import { failureLog } from './log'
import {
  createGatewayScoreStore,
  outcomeOfFailure,
  outcomeOfResponse,
  type GatewayCandidate,
  type GatewayScoreStore,
} from './gateway-score'

export const responseToBuffer = async (res: Response) => {
  if (!res.ok) {
    return null
  }
  const buffer = Buffer.from(await res.arrayBuffer())
  if (buffer.toString('utf-8').includes('window')) {
    throw new Error('redirected')
  }
  return buffer
}

export const limit = promiseLimit(16) as ReturnType<typeof promiseLimit<any>>

export const limitBy = _.memoize(<T extends unknown>(_key: string, count = 16) => {
  return promiseLimit<T>(count) as ReturnType<typeof promiseLimit<T>>
})

/**
 * Generic retry mechanism with exponential backoff
 */
const defaultRetryOpts = {
  delay: 10_000,
  attempts: 5,
}

export const retry = async <T>(
  fn: () => Promise<T>,
  options: Partial<typeof defaultRetryOpts> & { signal?: AbortSignal } = {},
) => {
  const opts = {
    ...defaultRetryOpts,
    ...options,
  }
  let lastErr: Error | null = null
  do {
    if (opts.signal?.aborted) throw new Error('aborted')
    try {
      return await fn()
    } catch (err) {
      lastErr = err as Error
      failureLog(lastErr.message)
    }
    opts.attempts -= 1
    if (opts.attempts) {
      if (opts.signal?.aborted) throw new Error('aborted')
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, opts.delay)
        opts.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            resolve()
          },
          { once: true },
        )
      })
    }
  } while (opts.attempts)
  throw lastErr
}

/**
 * Result caching utility with a time-to-live window.
 *
 * The freshness check compares a stored timestamp against the current time.
 * Reading that time from `Date.now()` directly forces every consumer's test
 * to either wait out a real duration or reach into global fake timers to
 * prove the window ever closes. The clock is injectable so a test can supply
 * a fixed or stepped `now` instead, and assert "still fresh" and "now stale"
 * without depending on wall-clock speed.
 *
 * The returned function also carries `reset()`, which drops the memoized value so
 * the next call re-runs the worker. Without it the only way to pick up a change
 * inside the window is to restart the process, which is a poor way to confirm a
 * deploy actually took effect.
 */
export const cacheResult = <T>(
  worker: () => Promise<T>,
  duration = 1000 * 60 * 60,
  { now = Date.now }: { now?: () => number } = {},
) => {
  let cached: null | {
    timestamp: number
    result: Promise<T>
  } = null

  const read = _.wrap(worker, (fn) => {
    if (cached) {
      const { timestamp, result } = cached
      if (timestamp > now() - duration) {
        return result
      }
    }
    cached = {
      timestamp: now(),
      result: fn(),
    }
    return cached.result
  })

  // Object.assign keeps the wrapped call signature (and its inference) intact for
  // every existing call site, which only ever invokes the function itself.
  return Object.assign(read, {
    /** Discard the memoized value so the next call rebuilds it from the worker. */
    reset: () => {
      cached = null
    },
  })
}

/** @deprecated No-op — controller registration was removed. Retained for API compatibility. */
export const cancelAllRequests = () => {}

export const getLimiter = (url: URL): ReturnType<typeof promiseLimit<Response>> => {
  return utils.limitBy<Response>(url.host)
}

/** Default pause: a real `setTimeout`, resolving once the requested duration has elapsed. */
const waitRealTime = (duration: number) => new Promise<void>((resolve) => setTimeout(resolve, duration))

/**
 * Throttles calls so at least `ms` elapses between the end of one call and
 * the start of the next.
 *
 * Both the clock and the pause mechanism are injectable. Reading the clock
 * from `Date.now()` alone would still leave a test waiting out `ms` on the
 * real `setTimeout`, or reaching into global fake timers, to prove the
 * spacing is correct. Injecting `wait` lets a test observe the exact
 * duration the throttle asks for and resolve it immediately, while the
 * injected `now` supplies the elapsed time that produced that duration —
 * together they let a test assert the spacing logic itself, with no
 * dependency on wall-clock speed.
 */
export const limitByTime = (
  ms: number,
  { now = Date.now, wait = waitRealTime }: { now?: () => number; wait?: (duration: number) => Promise<void> } = {},
) => {
  let last = 0
  const limiter = promiseLimit(1)
  return async () => {
    return limiter(async () => {
      const currentTime = now()
      const waitTime = last + ms - currentTime
      if (waitTime > 0) {
        await wait(waitTime)
      }
      last = now()
    })
  }
}

const ipfsCompatableFetch = async (url: URL, options: Parameters<typeof fetch>[1]) => {
  const limiter = getLimiter(url)
  const signal = options?.signal
  const limiterPromise = limiter(async () => {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    const timeoutSignal = AbortSignal.timeout(10_000)
    const anyAborted = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
    const fetchOptions = {
      redirect: 'follow',
      signal: anyAborted,
      ...options,
    } as const
    return fetch(url, fetchOptions)
  })
  if (!signal) return limiterPromise
  return Promise.race([
    limiterPromise,
    new Promise<never>((_, reject) => {
      if (signal.aborted) return reject(new DOMException('Aborted', 'AbortError'))
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
    }),
  ])
}

/**
 * Public IPFS gateways that no longer serve servers. ipfs.io, dweb.link, w3s.link and
 * nftstorage.link answer every server-side request with 429 ("switching to a service
 * worker gateway only"); cloudflare-ipfs.com is shut down; inbrowser.link verifies in a
 * browser and answers servers with 403. Token lists still name them in logo urls.
 */
export const RETIRED_PUBLIC_GATEWAYS: ReadonlySet<string> = new Set([
  'ipfs.io',
  'gateway.ipfs.io',
  'dweb.link',
  'w3s.link',
  'nftstorage.link',
  'cloudflare-ipfs.com',
  'cf-ipfs.com',
  'inbrowser.link',
])

/**
 * The `ipfs://` form of a url on a retired public gateway, or null for any other url.
 *
 * Handles the path form (`https://ipfs.io/ipfs/<cid>/<path>`) and the subdomain form
 * (`https://<cid>.ipfs.dweb.link/<path>`). Query strings are dropped: they only carry
 * hints like `?filename=` that the gateways we use do not need.
 */
export const retiredGatewayToIpfs = (url: URL): URL | null => {
  if (!url.protocol.startsWith('http')) return null
  if (RETIRED_PUBLIC_GATEWAYS.has(url.hostname)) {
    const match = url.pathname.match(/^\/ipfs\/([^/]+)(\/.*)?$/)
    if (!match) return null
    return new URL(`ipfs://${match[1]}${match[2] ?? ''}`)
  }
  const subdomain = url.hostname.match(/^([a-z0-9]+)\.ipfs\.(.+)$/i)
  if (!subdomain || !RETIRED_PUBLIC_GATEWAYS.has(subdomain[2])) return null
  const rest = url.pathname === '/' ? '' : url.pathname
  return new URL(`ipfs://${subdomain[1]}${rest}`)
}

export const urlToPossibleLocations = (url: string | URL, ipfsDomains: string[]) => {
  const urls: URL[] = []
  url = new URL(url as string | URL)
  const retired = ipfsDomains.length ? retiredGatewayToIpfs(url) : null
  if (retired) {
    // Try the gateways that still serve servers first, and the named gateway last, in
    // case it ever answers again.
    for (const domain of ipfsDomains) {
      urls.push(new URL(`${domain}${retired.host}${retired.pathname}`))
    }
    urls.push(url)
  } else if (url.protocol === 'ipfs:') {
    // Non-standard protocols (ipfs:) always have opaque origin ('null' per URL spec)
    const cid = `${url.host}${url.pathname}`
    // load balance across ipfs domains
    for (const domain of ipfsDomains) {
      urls.push(new URL(`${domain}${cid}`))
    }
  } else {
    urls.push(url)
  }
  for (const url of urls) {
    // support both http+https
    if (!url.protocol?.startsWith('http')) {
      failureLog(url.toString())
      throw new Error('unrecognized protocol')
    }
  }
  return urls
}

/** Gateway scores for this process. The server loads them at the start of a collection pass and saves them at the end. */
export const gatewayScores: GatewayScoreStore = createGatewayScoreStore()

/** Pairs each location with its origin, and marks the ones on a retired gateway, which are tried last. */
const candidatesOf = (urls: URL[], ipfsDomains: string[]): (GatewayCandidate & { url: URL })[] => {
  const configuredOrigins = new Set(ipfsDomains.map((domain) => new URL(domain).origin))
  return urls.map((url) => ({ url, origin: url.origin, retired: !configuredOrigins.has(url.origin) }))
}

/** True for an address that goes through the configured gateways, so its attempts are scored. */
const isGatewayRouted = (url: URL, ipfsDomains: string[]): boolean => {
  if (url.protocol === 'ipfs:') return true
  return ipfsDomains.length > 0 && retiredGatewayToIpfs(url) !== null
}

/**
 * How long one gateway may take before the walk moves on to the next. A gateway that is slow to start a
 * file used to end the whole walk, because the caller's signal covered every gateway at once.
 */
export const GATEWAY_ATTEMPT_MS = 3000

/**
 * The signal for one gateway attempt: its own window, and the caller's signal when there is one, so the
 * attempt never outlives the caller's deadline.
 *
 * @param callerSignal The caller's signal, if any.
 * @param windowMs The attempt's window in milliseconds.
 * @returns The signal the attempt runs under.
 */
const attemptSignal = (callerSignal: AbortSignal | null | undefined, windowMs: number): AbortSignal => {
  const window = AbortSignal.timeout(windowMs)
  return callerSignal ? AbortSignal.any([callerSignal, window]) : window
}

/**
 * Fetch from an IPFS address through the gateways, in the order the scores give. Every gateway but the last
 * gets its own window of `attemptMs`, so a slow gateway hands the request to the next one. The last gateway, and
 * any plain address, runs under the caller's signal alone.
 */
const iterativeIpfsCompatableFetch = async (
  url: string | URL,
  options?: Parameters<typeof fetch>[1],
  ipfsDomains: string[] = [],
  scores: GatewayScoreStore = gatewayScores,
  attemptMs: number = GATEWAY_ATTEMPT_MS,
) => {
  let lastErr: Error | null = null
  let lastRefusal: Response | null = null
  const parsed = new URL(url)
  const routed = isGatewayRouted(parsed, ipfsDomains)
  const candidates = candidatesOf(urlToPossibleLocations(parsed, ipfsDomains), ipfsDomains)
  // Only gateway addresses are ordered and scored; a plain address has one place and keeps its own history out of the table.
  const attempts = routed ? scores.order(candidates) : candidates
  for (const [index, attempt] of attempts.entries()) {
    // Only configured gateways are scored. A retired host can name the file in its host name, so scoring it would
    // add a row per file; it is always tried last anyway.
    const scored = routed && !attempt.retired
    const windowed = routed && index < attempts.length - 1
    const startedMs = scores.now()
    try {
      const attemptOptions = windowed ? { ...options, signal: attemptSignal(options?.signal, attemptMs) } : options
      const response = await ipfsCompatableFetch(attempt.url, attemptOptions)
      if (scored) scores.record(attempt.origin, outcomeOfResponse(response, scores.now() - startedMs))
      if (response.ok) return response
      // A gateway that answers 429, 403 or 5xx has not served the content, so the
      // next gateway gets the request. The last refusal is kept to hand back if
      // none of them can serve it.
      lastRefusal = response
      // Origin and path only: a paid gateway carries its key in the query string.
      failureLog('%o answered %o', `${attempt.url.origin}${attempt.url.pathname}`, response.status)
    } catch (err) {
      if (scored) scores.record(attempt.origin, outcomeOfFailure({ signal: options?.signal ?? undefined }))
      lastErr = err as Error
      failureLog(lastErr.message)
    }
  }
  if (lastRefusal) return lastRefusal
  throw lastErr
}

export { iterativeIpfsCompatableFetch as fetch }
