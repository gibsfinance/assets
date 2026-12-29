/**
 * @module collect/solana-metadata-settings
 *
 * Settings for the Solana issuer-metadata collector, read once from the environment. Pure: the
 * caller passes the environment in, so tests never touch `process.env`.
 *
 * The JSON-RPC address may carry an API key in its path, so it is never written to a log line.
 */
import { parsePositiveInteger } from './coingecko-top-tokens-settings'

/**
 * The provider key. A list under it names a Solana token by its issuer's own metadata, so it is
 * separate from every provider that reads a token list.
 */
export const solanaMetadataProviderKey = 'solana-metadata'

/** The public mainnet endpoint. Its limits are low, so the default spacing below stays under them. */
export const DEFAULT_SOLANA_RPC_URL = 'https://api.mainnet-beta.solana.com'

/** The gap between two JSON-RPC requests. Four a second keeps the public endpoint under its limit. */
export const DEFAULT_SOLANA_RPC_INTERVAL_MILLISECONDS = 250

/** Everything the Solana issuer-metadata collector reads from the environment. */
export type SolanaMetadataSettings = {
  /** The JSON-RPC address that answers `getMultipleAccounts`. */
  rpcUrl: string
  /** The shortest gap between two JSON-RPC requests. */
  rpcIntervalMilliseconds: number
}

/** Whether a value is an absolute http or https address. Anything else falls back to the default. */
const httpAddressOrNull = (value: string | undefined): string | null => {
  if (!value) return null
  try {
    const { protocol } = new URL(value)
    return protocol === 'https:' || protocol === 'http:' ? value : null
  } catch {
    return null
  }
}

/**
 * Read the collector's settings from an environment.
 *
 * @param env - The environment, normally `process.env`.
 * @returns The JSON-RPC address and spacing, with defaults for anything unset or invalid.
 */
export const readSolanaMetadataSettings = (env: Record<string, string | undefined>): SolanaMetadataSettings => ({
  rpcUrl: httpAddressOrNull(env.SOLANA_RPC_URL) ?? DEFAULT_SOLANA_RPC_URL,
  rpcIntervalMilliseconds: parsePositiveInteger(env.SOLANA_RPC_INTERVAL_MS, DEFAULT_SOLANA_RPC_INTERVAL_MILLISECONDS),
})
