/**
 * @module item-image/chain-reader
 * Reads one contract function on one chain, with a gas cap and a time limit. The outcome says whether
 * the contract answered, reverted, or could not be reached. An RPC address can carry a key, so an
 * error from the transport is never passed on: only its kind is kept.
 */
import {
  type Abi,
  type Chain,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  createPublicClient,
  fallback,
  http,
  RpcRequestError,
} from 'viem'
import { readContract } from 'viem/actions'
import { NO_DEADLINE, untilAborted } from './deadline'
import { fetchPublic } from '../server/url-guard'

/** One contract read. */
export interface ContractRead {
  address: `0x${string}`
  abi: Abi
  functionName: string
  args: readonly unknown[]
  /** Most gas this read may use. Absent, the reader's cap applies; a known collection sets a larger one. */
  gasLimit?: bigint
}

/** What a read came back with: the value, a revert (the contract refused), or no answer from the chain. */
export type ContractReadOutcome = { ok: true; value: unknown } | { ok: false; reason: 'reverted' | 'unavailable' }

/** Options for one read. `deadline` ends the wait when the request's time is up. */
export interface ContractReadOptions {
  deadline?: AbortSignal
}

/** Reads one call against a chain. */
export type ContractReader = (request: ContractRead, options?: ContractReadOptions) => Promise<ContractReadOutcome>

/** Options for a reader. `read` is the viem call, replaced in tests. */
export interface ChainReaderOptions {
  chain: Chain
  /** Time one call may take, per RPC address, in milliseconds. */
  timeoutMs: number
  /** Most gas one read may use. It bounds a contract that computes its answer on chain. */
  gasCap: bigint
  /**
   * RPC addresses the operator configured. They connect without the public-address check, because one may sit on
   * the local network. Every other address connects through `fetchPublic`.
   */
  trustedUrls?: readonly string[]
  read?: typeof readContract
}

/**
 * Build a reader for one chain. Its RPC addresses are tried in order.
 *
 * @param options The chain, the time limit, the gas cap and an optional read function.
 * @returns A reader that never throws: a failure becomes `unavailable`.
 */
export function createChainReader({
  chain,
  timeoutMs,
  gasCap,
  trustedUrls = [],
  read = readContract,
}: ChainReaderOptions): ContractReader {
  const urls = chain.rpcUrls.default.http
  if (urls.length === 0) return async () => ({ ok: false, reason: 'unavailable' })
  const trusted = new Set(trustedUrls)
  // ccipRead off: a contract that reverts with OffchainLookup (ERC-3668) names URLs, and viem would
  // fetch them, which would bypass the private-address guard. The revert is then reported as a refusal.
  const client = createPublicClient({
    chain,
    ccipRead: false,
    transport: fallback(
      urls.map((url) =>
        // A public address connects only to public addresses, at connect time, as the outbound guard does.
        http(url, { timeout: timeoutMs, retryCount: 0, fetchFn: trusted.has(url) ? undefined : publicFetch }),
      ),
    ),
  })
  return async (request, { deadline = NO_DEADLINE } = {}) => {
    // An expired request makes no call. A call that is running when the deadline passes is not cancelled
    // (viem's readContract takes no signal); the transport's timeoutMs bounds it.
    if (deadline.aborted) return { ok: false, reason: 'unavailable' }
    try {
      const { gasLimit = gasCap, ...contractRequest } = request
      const call = read(client, { ...contractRequest, gas: gasLimit } as Parameters<typeof readContract>[1])
      const value: unknown = await untilAborted(call, deadline)
      return { ok: true, value }
    } catch (error) {
      return { ok: false, reason: classifyReadError(error) }
    }
  }
}

/** `fetch` for viem's transport on a public address: the outbound guard decides which connections open. */
const publicFetch = fetchPublic as unknown as typeof fetch

/**
 * Whether a failed read is the contract refusing (a revert, or no data where a value was due), or the
 * chain failing. The message of the second kind is dropped, because it names the RPC address.
 *
 * @param error The error viem threw.
 * @returns `reverted` when the contract answered with a refusal, otherwise `unavailable`.
 */
function classifyReadError(error: unknown): 'reverted' | 'unavailable' {
  const refused = (error as { walk?: (test: (inner: unknown) => boolean) => unknown }).walk?.(
    (inner) =>
      inner instanceof ContractFunctionRevertedError ||
      inner instanceof ContractFunctionZeroDataError ||
      isEvmExecutionError(inner),
  )
  return refused ? 'reverted' : 'unavailable'
}

/** An EVM execution failure the node returns as an RPC error (code -32003), such as an invalid opcode. The node ran the call. */
const EVM_EXECUTION_FAILURE = /^EVM error|execution reverted/i

function isEvmExecutionError(error: unknown): boolean {
  return error instanceof RpcRequestError && EVM_EXECUTION_FAILURE.test(error.details)
}
