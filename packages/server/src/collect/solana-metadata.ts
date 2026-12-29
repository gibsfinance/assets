import { failureLog, limitBy } from '@gibs/utils'

import * as db from '../db'
import * as utils from '../utils'
import { terminalCounterTypes, terminalRowTypes } from '../log/types'
import { BaseCollector, type DiscoveryManifest } from './base-collector'
import { SOLANA_CHAIN_IDENTIFIER, SOLANA_NETWORK_TYPE } from './jupiter-parse'
import { resolveIssuerImages } from './solana-metadata-image'
import { createSolanaRpc } from './solana-rpc'
import { readSolanaMetadataSettings, solanaMetadataProviderKey } from './solana-metadata-settings'
import { publishWalkedList, resolveListVersion } from './versioned-lists'

const providerKey = solanaMetadataProviderKey
const providerName = 'Solana issuer metadata'

/** The one list this collector writes: every known Solana token whose issuer names a logo. */
const listKey = 'issuer-metadata'
const listName = 'Solana: issuer metadata'

/** Tokens stored at once while the list is walked. */
const INSERT_CONCURRENCY = 8

/**
 * Longest wait for one logo download. The default is 3 s, which made a slow issuer host's logo a
 * permanent miss (the sampled miss rate was about 3 % of logos). This pass has no deadline of its own.
 */
const LOGO_TIMEOUT_MILLISECONDS = 10_000

const settings = readSolanaMetadataSettings(process.env)
const solanaRpc = createSolanaRpc({
  rpcUrl: settings.rpcUrl,
  intervalMilliseconds: settings.rpcIntervalMilliseconds,
  log: failureLog,
})

/** A token that has a logo address, with its stable position in the list. */
type IssuerToken = db.KnownChainToken & { imageAddress: string; orderIdx: number }

/** The list produced by discover() and walked by collect(). */
type PreparedList = {
  providerId: string
  listId: string
  /** The list's own registered licence (see insertList), for effectiveEntryLicense. */
  license: string | null
  tokens: IssuerToken[]
}

/**
 * Collector for the logos Solana token issuers publish in their own metadata.
 *
 * Phase 1 (discover): reads the tokens other providers already hold on Solana, follows each
 *   mint to its metadata document, and keeps the mints whose document names a logo. Those form
 *   the one list. Only an JSON-RPC failure throws; a document that cannot be read is logged and
 *   skipped.
 * Phase 2 (collect): stores each logo through the shared image pipeline, then publishes the list.
 *
 * The list's members are the mints with a logo. A mint that leaves that set moves the list to a
 * new version (see `resolveListVersion`).
 */
class SolanaMetadataCollector extends BaseCollector {
  readonly key = providerKey

  private networkId: string | null = null
  private prepared: PreparedList | null = null

  async discover(signal: AbortSignal): Promise<DiscoveryManifest> {
    // Reuse an existing row, as Jupiter does: a bare issue() would throw on the second cycle.
    const row =
      utils.terminal.get(providerKey) ?? utils.terminal.issue({ type: terminalRowTypes.SETUP, id: providerKey })
    this.prepared = null
    try {
      const known = await db.getKnownChainTokens(SOLANA_CHAIN_IDENTIFIER, providerKey)
      const images = await resolveIssuerImages({
        mints: known.map((token) => token.providedId),
        rpc: solanaRpc,
        signal,
      })
      if (signal.aborted) return []

      const [provider] = await db.insertProvider({ key: providerKey, name: providerName })
      const network = await db.insertNetworkFromChainId(SOLANA_CHAIN_IDENTIFIER, SOLANA_NETWORK_TYPE)
      this.networkId = network.networkId

      const imageByMint = new Map(images.map((entry) => [entry.mint, entry.imageAddress]))
      const tokens = known
        .flatMap((token) => {
          const imageAddress = imageByMint.get(token.providedId)
          return imageAddress ? [{ ...token, imageAddress }] : []
        })
        .map((token, orderIdx) => ({ ...token, orderIdx }))
      if (tokens.length === 0) return []

      const [list] = await db.insertList({
        providerId: provider.providerId,
        providerKey,
        networkId: network.networkId,
        key: listKey,
        name: listName,
        ...(await resolveListVersion({
          providerId: provider.providerId,
          listKey,
          addresses: tokens.map((token) => token.providedId),
        })),
      })
      this.prepared = { providerId: provider.providerId, listId: list.listId, license: list.license, tokens }
      return [{ providerKey, lists: [{ listKey, listId: list.listId }] }]
    } finally {
      row.complete()
    }
  }

  async collect(signal: AbortSignal): Promise<void> {
    const networkId = this.networkId
    const prepared = this.prepared
    if (!networkId || !prepared) return

    // Reuse discover()'s row, which complete() never removes.
    const row =
      utils.terminal.get(providerKey) ?? utils.terminal.issue({ type: terminalRowTypes.SETUP, id: providerKey })
    const limit = limitBy<IssuerToken>(`${providerKey}-insert`, INSERT_CONCURRENCY)
    try {
      row.createCounter(terminalCounterTypes.TOKEN)
      row.incrementTotal(
        terminalCounterTypes.TOKEN,
        new Set(prepared.tokens.map((token) => `${listKey}:${token.providedId}`)),
      )
      let stored = 0
      await limit.map(prepared.tokens, async (token) => {
        if (signal.aborted) return
        try {
          await db.fetchImageAndStoreForToken({
            listId: prepared.listId,
            listTokenOrderId: token.orderIdx,
            uri: token.imageAddress,
            originalUri: token.imageAddress,
            providerKey,
            listLicense: prepared.license,
            signal,
            imageTimeoutMilliseconds: LOGO_TIMEOUT_MILLISECONDS,
            token: {
              name: token.name,
              symbol: token.symbol,
              decimals: token.decimals,
              networkId,
              // Base58 mint, kept verbatim, as Jupiter does.
              providedId: token.providedId,
            },
          })
          stored += 1
          row.increment(terminalCounterTypes.TOKEN, `${listKey}:${token.providedId}`)
        } catch (error) {
          row.increment('erred', `${listKey}:${token.providedId}`)
          failureLog('token %o/%o/%o failed: %o', providerKey, listKey, token.providedId, (error as Error).message)
        }
      })
      await publishWalkedList({
        providerKey,
        list: { providerId: prepared.providerId, listKey, listId: prepared.listId },
        stored,
        signal,
      })
    } finally {
      row.complete()
    }
  }
}

const instance = new SolanaMetadataCollector()
export default instance

/**
 * Standalone entry point that runs both phases, mirroring the other collectors' convenience export.
 */
export const collect = async (signal: AbortSignal) => {
  await instance.discover(signal)
  await instance.collect(signal)
}
