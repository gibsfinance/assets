/**
 * @module collect/solana-rpc
 *
 * A small Solana JSON-RPC client for `getMultipleAccounts`. It spaces every attempt, waits out a
 * rate limit (429), retries server errors and dropped connections with a growing wait, and
 * throws when the call cannot be completed, so the collector fails for the pass. A failed read
 * must not look like an empty answer.
 *
 * The JSON-RPC address is never written to a log or an error message: it may carry an API key in its
 * path, which a query-parameter redaction would not remove.
 */
import { delay } from '../utils/delay'
import { retryAfterMilliseconds } from './coingecko-client'
import type { RawAccount } from './solana-metadata-parse'

/** Most accounts one `getMultipleAccounts` call may name. */
export const MAXIMUM_ACCOUNTS_PER_CALL = 100

/** Most retries for one call before it is given up. */
export const MAXIMUM_RETRIES = 5

/** How long to wait after a 429 answer that carries no `retry-after` header. */
export const RATE_LIMIT_WAIT_MILLISECONDS = 60_000

/** The wait after a server error or a dropped connection grows by this much per retry. */
export const SERVER_ERROR_WAIT_STEP_MILLISECONDS = 5_000

/** How the JSON-RPC encodes each account: parsed where the program has a parser, or raw bytes. */
export type AccountEncoding = 'jsonParsed' | 'base64'

/** What the collector needs from the JSON-RPC. */
export type SolanaRpc = {
  /**
   * The accounts at `addresses`, in the same order. A missing account is `null`.
   * Throws when the call cannot be completed.
   */
  getMultipleAccounts: (addresses: string[], encoding: AccountEncoding, signal: AbortSignal) => Promise<RawAccount[]>
}

/** Everything the client depends on from outside. Each part can be replaced in a test. */
export type SolanaRpcDependencies = {
  rpcUrl: string
  intervalMilliseconds: number
  fetchImplementation?: typeof fetch
  /** Signal-aware pause, in milliseconds. */
  wait?: (milliseconds: number, signal?: AbortSignal) => Promise<void>
  /** Receives one line per retry. */
  log?: (message: string) => void
}

/** The `result` of a call, as the endpoint sends it. */
type RpcResult = { value?: unknown } | undefined

/** The JSON body of an answer: either a `result` or an `error`. */
type RpcAnswer = { result?: RpcResult; error?: { message?: unknown } }

/** One attempt's outcome: an answer, or a reason to try again after a wait. */
type Attempt = { kind: 'answer'; result: RpcResult } | { kind: 'retry'; reason: string; waitMilliseconds: number }

/**
 * Build a client for one JSON-RPC address.
 *
 * Every attempt, the first one included, waits `intervalMilliseconds`. A 429 waits the
 * `retry-after` the server names, or a minute. A 5xx or a dropped connection waits five
 * seconds longer on each retry. Any other status, or an error in the answer, is final.
 *
 * @param dependencies - The address, the spacing and the injected fetch, wait and log.
 * @returns The client.
 */
export const createSolanaRpc = ({
  rpcUrl,
  intervalMilliseconds,
  fetchImplementation = fetch,
  wait = delay,
  log = () => {},
}: SolanaRpcDependencies): SolanaRpc => {
  const attemptOnce = async (body: string, signal: AbortSignal, retry: number): Promise<Attempt> => {
    const serverWait = SERVER_ERROR_WAIT_STEP_MILLISECONDS * (retry + 1)
    let response: Response
    try {
      response = await fetchImplementation(rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        signal,
      })
    } catch (error) {
      if (signal.aborted) throw error
      return { kind: 'retry', reason: 'the connection failed', waitMilliseconds: serverWait }
    }
    if (response.status === 429) {
      const retryAfter = retryAfterMilliseconds(response.headers.get('retry-after'))
      return {
        kind: 'retry',
        reason: 'the endpoint rate limited',
        waitMilliseconds: retryAfter ?? RATE_LIMIT_WAIT_MILLISECONDS,
      }
    }
    if (response.status >= 500) {
      return { kind: 'retry', reason: `the endpoint answered ${response.status}`, waitMilliseconds: serverWait }
    }
    if (!response.ok) throw new Error(`Solana JSON-RPC answered ${response.status}`)
    const answer = (await response.json()) as RpcAnswer
    if (answer.error) throw new Error(`Solana JSON-RPC refused the call: ${String(answer.error.message)}`)
    return { kind: 'answer', result: answer.result }
  }

  const callWithRetries = async (body: string, signal: AbortSignal): Promise<RpcResult> => {
    for (let retry = 0; ; retry += 1) {
      await wait(intervalMilliseconds, signal)
      const attempt = await attemptOnce(body, signal, retry)
      if (attempt.kind === 'answer') return attempt.result
      if (retry === MAXIMUM_RETRIES) {
        throw new Error(`Solana JSON-RPC gave up after ${MAXIMUM_RETRIES} retries: ${attempt.reason}`)
      }
      log(`Solana JSON-RPC retry ${retry + 1} after ${attempt.waitMilliseconds} ms: ${attempt.reason}`)
      await wait(attempt.waitMilliseconds, signal)
    }
  }

  return {
    getMultipleAccounts: async (addresses, encoding, signal) => {
      const accounts: RawAccount[] = []
      for (let start = 0; start < addresses.length; start += MAXIMUM_ACCOUNTS_PER_CALL) {
        const chunk = addresses.slice(start, start + MAXIMUM_ACCOUNTS_PER_CALL)
        const body = JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'getMultipleAccounts',
          params: [chunk, { encoding }],
        })
        const result = await callWithRetries(body, signal)
        const values = result?.value
        if (!Array.isArray(values) || values.length !== chunk.length) {
          throw new Error('Solana JSON-RPC answered without one account per address')
        }
        accounts.push(...(values as RawAccount[]))
      }
      return accounts
    },
  }
}
