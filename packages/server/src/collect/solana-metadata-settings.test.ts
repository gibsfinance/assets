import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SOLANA_RPC_INTERVAL_MILLISECONDS,
  DEFAULT_SOLANA_RPC_URL,
  readSolanaMetadataSettings,
} from './solana-metadata-settings'

describe('readSolanaMetadataSettings', () => {
  it('uses the public endpoint and its spacing when nothing is set', () => {
    expect(readSolanaMetadataSettings({})).toEqual({
      rpcUrl: DEFAULT_SOLANA_RPC_URL,
      rpcIntervalMilliseconds: DEFAULT_SOLANA_RPC_INTERVAL_MILLISECONDS,
    })
  })

  it('reads a valid http or https endpoint and a whole-number spacing', () => {
    expect(
      readSolanaMetadataSettings({ SOLANA_RPC_URL: 'https://rpc.example/key', SOLANA_RPC_INTERVAL_MS: '50' }),
    ).toEqual({
      rpcUrl: 'https://rpc.example/key',
      rpcIntervalMilliseconds: 50,
    })
  })

  it('falls back to the default for an endpoint that is not http or https, or does not parse', () => {
    expect(readSolanaMetadataSettings({ SOLANA_RPC_URL: 'wss://rpc.example' }).rpcUrl).toBe(DEFAULT_SOLANA_RPC_URL)
    expect(readSolanaMetadataSettings({ SOLANA_RPC_URL: 'not a url' }).rpcUrl).toBe(DEFAULT_SOLANA_RPC_URL)
    expect(readSolanaMetadataSettings({ SOLANA_RPC_URL: '' }).rpcUrl).toBe(DEFAULT_SOLANA_RPC_URL)
  })

  it('falls back to the default for a spacing that is not a whole number of at least one', () => {
    expect(readSolanaMetadataSettings({ SOLANA_RPC_INTERVAL_MS: '0' }).rpcIntervalMilliseconds).toBe(
      DEFAULT_SOLANA_RPC_INTERVAL_MILLISECONDS,
    )
    expect(readSolanaMetadataSettings({ SOLANA_RPC_INTERVAL_MS: '1.5' }).rpcIntervalMilliseconds).toBe(
      DEFAULT_SOLANA_RPC_INTERVAL_MILLISECONDS,
    )
  })
})
