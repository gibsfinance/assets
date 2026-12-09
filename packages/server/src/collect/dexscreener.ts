import { failureLog, limitBy, responseToBuffer } from '@gibs/utils'
import {
  chainIdToChain,
  type ChainType,
  dexscreenerApi,
  type IInfo,
  type IToken,
  type TokenPairsResponse,
} from '@gibs/dexscreener'
import { Collector } from '@gibs/dexscreener/collector'

import { fetch } from '../fetch'
import * as db from '../db'
import { toCAIP2 } from '../chain-id'
import * as utils from '../utils'
import type { Network } from '../db/schema-types'
import { terminalCounterTypes, terminalLogTypes, type TerminalRowProxy, terminalRowTypes } from '../log/types'
import { BaseCollector, type DiscoveryManifest } from './base-collector'
import {
  DEXSCREENER_CHAIN_ICON_RECHECK_MS,
  dexscreenerChainIconCacheKey,
  dexscreenerChainIconUrl,
  readChainIcon,
} from './dexscreener-chain-icons'

const providerKey = 'dexscreener'

type ChainEntry = NonNullable<ReturnType<typeof chainIdToChain.get>>

class TerminalLinkedCollector extends Collector {
  protected infoCheck = new Set<string>()
  protected row: TerminalRowProxy
  constructor(chainKey: string, chainType: ChainType, chainId: number, signal: AbortSignal, row: TerminalRowProxy) {
    super(chainKey, chainType, chainId, signal)
    this.row = row
  }
  setInfo(address: string, info: IInfo) {
    super.setInfo(address, info)
    if (!this.infoCheck.has(address)) {
      this.infoCheck.add(address)
      this.row.increment('image', new Set([address]))
    }
  }
  setToken(token: IToken) {
    const result = super.setToken(token)
    if (result) {
      this.row.incrementTotal(terminalCounterTypes.TOKEN, `${this.chainId}-${token.address.toLowerCase()}`)
    }
    return result
  }
  async tokenPairs(token: string) {
    const section = this.row.get(providerKey)!
    const chainTokenId = utils.counterId.token([this.chainId, token])
    const task = section.task(chainTokenId, {
      type: terminalRowTypes.STORAGE,
      id: 'pairs',
      kv: {
        type: this.chainType,
        address: token,
        key: this.chainKey,
        id: this.chainId.toString(),
      },
    })
    // should always finish within 200ms (rate limit)
    const key = `${providerKey}-${this.chainKey}-${token}-pairs`
    const pairs = await db.cachedJSON<TokenPairsResponse>(key, this.signal, async (signal) => {
      return (await super.tokenPairs(token, signal))!
    })
    this.row.increment(terminalCounterTypes.TOKEN, chainTokenId)
    task.complete()
    return pairs
  }
}

/** Records that a chain's icon was checked, so later passes skip it until the recheck window ends. */
const recordChainIconCheck = (chainKey: string) =>
  db.insertCacheRequest({
    key: dexscreenerChainIconCacheKey(chainKey),
    value: 'checked',
    expiresAt: new Date(Date.now() + DEXSCREENER_CHAIN_ICON_RECHECK_MS).toISOString(),
  })

class DexscreenerCollector extends BaseCollector {
  readonly key = 'dexscreener'

  async discover(_signal: AbortSignal): Promise<DiscoveryManifest> {
    const [provider] = await db.insertProvider({
      key: providerKey,
      name: 'DexScreener',
    })
    const network = await db.insertNetworkFromChainId(0)
    await db.insertList({
      providerId: provider.providerId,
      networkId: network.networkId,
      key: 'api',
      name: 'DexScreener',
    })

    return [
      {
        providerKey,
        lists: [{ listKey: 'api' }],
      },
    ]
  }

  async collect(signal: AbortSignal): Promise<void> {
    const row = utils.terminal.issue({
      type: terminalRowTypes.SETUP,
      id: providerKey,
    })
    try {
      const [provider] = await db.insertProvider({
        key: providerKey,
        name: 'DexScreener',
      })
      const network = await db.insertNetworkFromChainId(0)
      const [listOfAllTokens] = await db.insertList({
        providerId: provider.providerId,
        networkId: network.networkId,
        key: 'api',
        name: 'DexScreener',
      })
      const [latestProfiles, latestBoosted, topBoosted] = await Promise.all([
        dexscreenerApi.getLatestTokenProfiles({ signal }),
        dexscreenerApi.getLatestTokenBoosts({ signal }),
        dexscreenerApi.getTopTokenBoosts({ signal }),
      ])
      const allChainIds = new Set<string>()
      latestProfiles.forEach((profile) => {
        allChainIds.add(profile.chainId)
      })
      latestBoosted.forEach((boost) => {
        allChainIds.add(boost.chainId)
      })
      topBoosted.forEach((boost) => {
        allChainIds.add(boost.chainId)
      })
      const chainBlacklist = new Set<string>()
      for (const chainId of allChainIds.values()) {
        const chain = chainIdToChain.get(chainId)
        if (!chain) {
          chainBlacklist.add(chainId)
          continue
        }
      }
      row.createCounter('blacklisted', true)
      row.increment('blacklisted', chainBlacklist)
      const placeholderChainKeys = new Set<string>()
      await limitBy<[string, ChainEntry]>('dexscreener', 32).map(
        [...chainIdToChain.entries()],
        async ([key, chain]) => {
          if (signal.aborted) return
          // Checked within the recheck window: skip before any request. A placeholder or a stored icon
          // writes this entry; a network error or a non-2xx answer does not, so the next pass retries it.
          if (await db.getCachedRequest(dexscreenerChainIconCacheKey(key))) return
          const url = new URL(dexscreenerChainIconUrl(key))
          const download = await fetch(url, { signal })
            .then(responseToBuffer)
            .catch((error: unknown) => {
              failureLog('Failed to fetch icon for %o: %o', key, error)
              return null
            })
          if (!download) return
          const reading = await readChainIcon(download)
          if (reading.kind === 'unusable') {
            failureLog('Icon for %o is not a usable image', key)
            return
          }
          if (reading.kind === 'placeholder') {
            placeholderChainKeys.add(key)
            await recordChainIconCheck(key)
            return
          }
          try {
            // Non-Ethereum-Virtual-Machine chains carry a namespaced CAIP-2 id
            // (solana-501, ton-607); EVM chains fall back to their numeric id,
            // which insertNetworkFromChainId normalizes to eip155-<id>.
            const stored = await db.transaction(async (tx) => {
              const network = await db.insertNetworkFromChainId(chain.caip2 ?? chain.id, chain.type, tx)
              return db.fetchImageAndStoreForNetwork(
                {
                  network,
                  uri: reading.image,
                  originalUri: url.href,
                  // The collector's key, not its row id. Every other caller passes the
                  // key, and it is now what decides whether this icon outranks the one
                  // already in place — a provider id matches no entry in `collectables`,
                  // so it would sort last and never win a chain another collector had
                  // already claimed.
                  providerKey,
                  signal,
                },
                tx,
              )
            })
            if (stored) await recordChainIconCheck(key)
          } catch (error) {
            // insertNetworkFromChainId rejects a chain whose bare numeric id is actually a
            // non-Ethereum-Virtual-Machine chain mis-numbered as eip155 (isFakedEvmReference)
            // — chainIdToChain carries Tron this way (viem's `tron` chain, id 728126428, no
            // caip2 override). Skip the one chain's icon rather than aborting the whole
            // `.map()` batch — every other chain still gets stored.
            failureLog('Failed to store network for %o: %o', key, error)
          }
        },
      )
      row.createCounter('placeholder', true)
      row.increment('placeholder', placeholderChainKeys)

      const nativeTokens = new Map<ChainType | `${ChainType}-${number}`, string[]>([
        ['evm-369', ['0xA1077a294dDE1B09bB078844df40758a5D0f9a27']],
        ['evm-1', ['0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2']],
        ['solana', ['So11111111111111111111111111111111111111112']],
      ])
      const relevantChains = [...chainIdToChain.entries()].filter(([key]) => {
        return key === 'pulsechain' || key === 'ethereum'
      })
      const section = row.issue(providerKey)
      row.createCounter(terminalCounterTypes.NETWORK)
      row.incrementTotal(
        terminalCounterTypes.NETWORK,
        utils.mapToSet.network(relevantChains, ([, c]) => c.id),
      )
      row.createCounter(terminalCounterTypes.TOKEN)
      row.incrementTotal(terminalCounterTypes.TOKEN, new Set())
      row.createCounter('image', true)
      await Promise.all(
        relevantChains.map(async ([key, chain]) => {
          const { getDrizzle } = await import('../db/drizzle')
          const { eq: eqOp, and: andOp } = await import('drizzle-orm')
          const schemaMod = await import('../db/schema')
          // network.chain_id stores CAIP-2 strings (eip155-369) since the April migration,
          // so the bare numeric id never matches — convert before querying. The
          // `caip2` override has to win the same way it does where these rows are
          // written above, because for a non-Ethereum-Virtual-Machine chain the
          // numeric `id` is a DexScreener-internal handle rather than a chain id:
          // Solana's is 900 and TON's is 1. Deriving from it alone looks for
          // `eip155-900` where the row was written as `solana-501`, and asks for
          // `eip155-1` — Ethereum mainnet — on behalf of TON. Only the type
          // conjunct above keeps that second one from matching another chain's row
          // outright, which is far too little to rest on.
          const [network] = (await getDrizzle()
            .select()
            .from(schemaMod.network)
            .where(
              andOp(
                eqOp(schemaMod.network.type, chain.type),
                eqOp(schemaMod.network.chainId, chain.caip2 ?? toCAIP2(chain.id.toString())),
              ),
            )
            .limit(1)) as Network[]
          const k = chain.id.toString()
          if (!network) {
            row.increment(terminalLogTypes.EROR, new Set([k]))
            row.increment(terminalCounterTypes.NETWORK, new Set([k]))
            return
          }
          const startingTokens = (nativeTokens.get(`${chain.type}-${chain.id}`) ?? nativeTokens.get(chain.type))!
          const collector = new TerminalLinkedCollector(key, chain.type, chain.id, signal, row)

          for (const token of startingTokens) {
            collector.markTokenAsPending(token)
          }
          let nextKeys: Set<string>
          while ((nextKeys = collector.getPendingTokens(16)).size) {
            if (signal.aborted) return
            await Promise.all([collector.collect(nextKeys, signal), collector.collectDecimals(nextKeys)])
          }
          const [all, header] = collector.toTokenLists()
          const addressToHeaderUri = new Map<string, string>(header)

          // Prepare tokens for batch insertion
          const tokenInserts = all.map((token, i) => ({
            type: 'erc20' as const,
            symbol: token.symbol,
            name: token.name,
            decimals: token.decimals,
            networkId: network.networkId,
            // Non-EVM chains carry case-sensitive base58 ids — only EVM addresses lowercase.
            providedId: db.normalizeProvidedId(token.address),
            index: i, // Keep track of original index for listTokenOrderId
          }))

          // Batch insert all tokens
          await db.insertTokenBatch(tokenInserts)

          // Create list associations and handle headers
          for (const [batchIndex, token] of all.entries()) {
            if (signal.aborted) break
            const chainTokenId = utils.counterId.token([chain.id, token.address])
            const task = section.task(`saving-${key}-${token.address.toLowerCase()}`, {
              type: terminalRowTypes.STORAGE,
              id: providerKey,
              kv: {
                key,
                chainId: chain.id,
                type: chain.type,
                address: token.address,
              },
            })

            try {
              // Use storeToken for list association (no image processing for now)
              const { listToken } = await db.storeToken({
                token: tokenInserts[batchIndex],
                listId: listOfAllTokens.listId,
                listTokenOrderId: batchIndex,
              })

              const headerUri = addressToHeaderUri.get(token.address.toLowerCase())
              if (!headerUri) {
                task.complete()
                continue
              }

              const headTask = section.task(`head-${key}-${token.address.toLowerCase()}`, {
                type: terminalRowTypes.STORAGE,
                id: providerKey,
                message: 'head',
                kv: {
                  key,
                  chainId: chain.id,
                  type: chain.type,
                  address: token.address,
                },
              })
              await db
                .fetchAndInsertHeader({
                  uri: headerUri,
                  originalUri: headerUri,
                  listTokenId: listToken.listTokenId,
                  providerKey: provider.providerId,
                })
                .catch((e) => {
                  row.increment(terminalLogTypes.EROR, new Set([chainTokenId]))
                  throw e
                })
                .finally(() => {
                  headTask.complete()
                })
            } catch (error) {
              row.increment(terminalLogTypes.EROR, new Set([chainTokenId]))
              failureLog('Failed to process token %o: %o', token.address, error)
            } finally {
              task.complete()
            }
          }
          row.increment(terminalCounterTypes.NETWORK, new Set([k]))
        }),
      )
      row.remove(providerKey)
    } finally {
      row.complete()
    }
  }
}

const instance = new DexscreenerCollector()
export default instance
export const collect = (signal: AbortSignal) => instance.collect(signal)
