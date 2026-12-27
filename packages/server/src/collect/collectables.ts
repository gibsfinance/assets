/**
 * @module collectables
 * Provider registry — the ordered list of all token data collectors.
 *
 * **Order matters**: position in this array determines image priority ranking.
 * Providers listed first get lower ranking numbers, which means their images
 * are preferred when multiple providers have the same token. The ranking is
 * computed by `sync-order.ts` at startup using RANKING_SPACING (1000) per provider.
 */
import chains from '../chains'
import '../utils'
import countriesCollector from './countries'
import TrustWalletCollector from './trustwallet'
import pulsexCollector from './pulsex'
import phuxCollector from './phux'
import pls369Collector from './pls369'
import InternetMoneyCollector from './internetmoney'
import UniswapTokenListsCollector from './uniswap-tokenlists'
import { RemoteTokenListCollector } from './remote-tokenlist'
import SmoldappCollector from './smoldapp'
import OmnibridgeCollector from './omnibridge'
import pulsechainCollector from './pulsechain'
import nineMM from './9mm'
import levinswapCollector from './levinswap'
import honeyswapCollector from './honeyswap'
import pancakeCollector from './pancake'
import quickswapCollector from './quickswap'
// import rollCollector from './roll' // app.tryroll.com DNS dead — domain no longer resolves
import scrollCollector from './scroll'
import setCollector from './set'
import klerosCollector from './kleros'
import dfynCollector from './dfyn'
import CoinGeckoCollector from './coingecko'
import coinGeckoTopTokensCollector from './coingecko-top-tokens'
import umaCollector from './uma'
import baofinanceCollector from './baofinance'
import compoundCollector from './compound'
import optimismCollector from './optimism'
import pumpiresCollector from './pumptires'
import dexscreenerCollector from './dexscreener'
import routescanCollector from './routescan'
import _ from 'lodash'
import gibsCollector from './gibs'
import ethereumListsCollector from './ethereum-lists'
import web3iconsCollector from './web3icons'
import cryptocurrencyIconsCollector from './cryptocurrency-icons'
import chainlistCollector from './chainlist'
// Additional curated third-party lists, each an actively-maintained source.
import aaveCollector from './aave'
import pancakeswapExtendedCollector from './pancakeswap-extended'
import pangolinCollector from './pangolin'
import arbitrumCollector from './arbitrum'
import mewCollector from './mew'
import jupiterCollector from './jupiter'
import solanaMetadataCollector from './solana-metadata'
import etherscanCollector from './etherscan'
// Bridge aggregators. Broad, cross-chain, and verified-only — see ./aggregator.
import lifiCollector from './lifi'
import relayCollector from './relay'
import nearIntentsCollector from './near-intents'
import debridgeCollector from './debridge'
import type { BaseCollector } from './base-collector'

/**
 * Helper function to get all available collector keys
 */
export const allCollectables = () => {
  return Object.keys(collectables()) as Collectable[]
}

/**
 * All known collectable provider keys.
 * The order here defines the default image priority ranking.
 */
type CollectableKey =
  | 'gibs'
  | 'pulsex'
  | 'smoldapp'
  | 'dexscreener'
  | 'countries'
  | 'pulsechain'
  | 'internetmoney'
  | 'midgard'
  | 'pumptires'
  | 'routescan'
  | 'trustwallet'
  | 'piteas'
  | 'pls369'
  | 'balancer'
  | 'phux'
  | 'uniswap-tokenlists'
  | 'kleros'
  | 'levinswap'
  | 'honeyswap'
  | 'pancake'
  | 'quickswap'
  // | 'roll' // DNS dead
  | 'scroll'
  | 'set'
  | 'omnibridge'
  | 'dfyn'
  | 'coingecko'
  | 'coingecko-top-tokens'
  | '9mm'
  | 'uma'
  | 'baofinance'
  | 'compound'
  | 'optimism'
  | 'aave'
  | 'pancakeswap-extended'
  | 'pangolin'
  | 'arbitrum'
  | 'etherscan'
  | 'mew'
  | 'jupiter'
  | 'lifi'
  | 'relay'
  | 'debridge'
  | 'near-intents'
  | 'ethereum-lists'
  | 'solana-metadata'
  | 'web3icons'
  | 'cryptocurrency-icons'
  | 'chainlist'

const buildCollectables = (): Record<CollectableKey, BaseCollector> => {
  const { bsc, mainnet, pulsechain, sepolia, pulsechainV4 } = chains()
  return {
    gibs: gibsCollector,
    pulsex: pulsexCollector,
    // smoldapp carries chain-native canonical logos keyed by chain id, so it must
    // outrank providers that serve bridged/provenance-styled art (internetmoney et al)
    // for tokens on their origin chain. Kept just below pulsex so the PulseX list
    // still leads on chain 369.
    smoldapp: new SmoldappCollector(),
    dexscreener: dexscreenerCollector,
    countries: countriesCollector,
    pulsechain: pulsechainCollector,
    internetmoney: new InternetMoneyCollector(),
    midgard: new RemoteTokenListCollector('midgard', {
      providerKey: 'midgard',
      listKey: 'all',
      tokenList:
        'https://raw.githubusercontent.com/pulsecoin-io/Midgard-tokenlist/refs/heads/main/midgard-tokenlist.json',
    }),
    pumptires: pumpiresCollector,
    routescan: routescanCollector,
    trustwallet: new TrustWalletCollector(),
    piteas: new RemoteTokenListCollector('piteas', {
      providerKey: 'piteas',
      listKey: 'exchange',
      tokenList: 'https://raw.githubusercontent.com/piteasio/app-tokens/main/piteas-tokenlist.json',
    }),
    pls369: pls369Collector,
    balancer: new RemoteTokenListCollector('balancer', {
      providerKey: 'balancer',
      listKey: 'exchange',
      tokenList: 'https://raw.githubusercontent.com/balancer/tokenlists/main/generated/balancer.tokenlist.json',
      blacklist: new Set(['0xEdF8b632b537d5993Adb5e2E15882CD791c284cB', '0xbf4906762C38F50bC7Be0A11BB452C944f6C72E1']),
    }),
    phux: phuxCollector,
    'uniswap-tokenlists': new UniswapTokenListsCollector(),
    kleros: klerosCollector,
    levinswap: levinswapCollector,
    honeyswap: honeyswapCollector,
    pancake: pancakeCollector,
    quickswap: quickswapCollector,
    // roll: rollCollector, // DNS dead
    scroll: scrollCollector,
    set: setCollector,
    omnibridge: new OmnibridgeCollector([
      {
        providerPrefix: 'pulsechain',
        foreign: { chain: mainnet, address: '0x1715a3E4A142d8b698131108995174F37aEBA10D', startBlock: 17_264_119 },
        home: { chain: pulsechain, address: '0x4fD0aaa7506f3d9cB8274bdB946Ec42A1b8751Ef', startBlock: 17_268_302 },
      },
      {
        // for wpls
        providerPrefix: 'pulsechain',
        type: 'omnibridge-wpls',
        foreign: { chain: mainnet, address: '0xe20E337DB2a00b1C37139c873B92a0AAd3F468bF', startBlock: 17_264_119 },
        home: { chain: pulsechain, address: '0x0e18d0d556b652794EF12Bf68B2dC857EF5f3996', startBlock: 17_268_302 },
      },
      {
        providerPrefix: 'tokensex',
        foreign: { chain: bsc, address: '0xb4005881e81a6ecd2c1f75d58e8e41f28d59c6b1', startBlock: 28_987_322 },
        home: { chain: pulsechain, address: '0xf1DFc63e10fF01b8c3d307529b47AefaD2154C0e', startBlock: 17_494_240 },
      },
      {
        providerPrefix: 'pulsechain',
        testnetPrefix: 'v4',
        foreign: { chain: sepolia, address: '0x546e37DAA15cdb82fd1a717E5dEEa4AF08D4349A', startBlock: 3_332_081 },
        home: { chain: pulsechainV4, address: '0x6B08a50865aDeCe6e3869D9AfbB316d0a0436B6c', startBlock: 16_564_312 },
      },
    ]),
    dfyn: dfynCollector,
    // LiFi outranks CoinGecko, and only CoinGecko: the two contest 2,630 tokens,
    // and on 97% of them LiFi's artwork is not CoinGecko's — 68% comes from
    // DeBank and 25% from Ondo, curators nothing else here represents. So the
    // choice between them is a real one rather than a mirror swap, and it is
    // settled the way a tie between two broad automated feeds should be: in
    // favour of the one that is maintained continuously.
    //
    // It stops here on purpose. Everything above is either chain-native
    // (smoldapp) or hand-curated for one ecosystem (Trust Wallet, balancer,
    // kleros, the Uniswap lists), and a routing aggregator has no standing to
    // overrule a person who chose that art deliberately. An aggregator may
    // outrank another aggregate source; it may not outrank a curator.
    lifi: lifiCollector,
    coingecko: new CoinGeckoCollector(),
    // The largest tokens by market capitalisation on about twenty chains, one ranked
    // list per chain (`top-tokens-<chain id>`). It reads the same CoinGecko artwork as the
    // full collector above, so it sits directly below it and decides no contested token.
    'coingecko-top-tokens': coinGeckoTopTokensCollector,
    '9mm': nineMM,
    uma: umaCollector,
    baofinance: baofinanceCollector,
    compound: compoundCollector,
    optimism: optimismCollector,
    // Additional curated third-party lists, each an actively-maintained source.
    // These sit below the chain-native and decentralized-exchange providers above
    // but above the broad fallbacks, so a curated logo still wins over the
    // ethereum-lists metadata dump and the pure network-icon sources.
    aave: aaveCollector,
    'pancakeswap-extended': pancakeswapExtendedCollector,
    pangolin: pangolinCollector,
    arbitrum: arbitrumCollector,
    // Etherscan's own token records, fetched only for tokens other providers already rank
    // (it has no endpoint that ranks tokens) and only on the chains and plan the key allows.
    // It sits below every curated list and every aggregator, so it may not overrule a source that
    // chose its art on purpose, and above the metadata dump and the network-icon fallbacks. This
    // is a precaution, not a measurement: no key that can call `tokeninfo` has run yet, so how
    // often its logos differ from the sources above is unknown. Revisit once real data exists.
    etherscan: etherscanCollector,
    // Jupiter's verified Solana universe, filed under solana-501 and split into one
    // list per meaningful tag (lst, meme, rwa, stable, and so on).
    jupiter: jupiterCollector,
    // MyEtherWallet's Ethereum mainnet token metadata (name/symbol/decimals, no logos).
    mew: mewCollector,
    // Relay and NEAR Intents, the two aggregators that do not outrank CoinGecko.
    //
    // Relay contests CoinGecko on 2,148 tokens, and on 94% of them the artwork it
    // would serve is CoinGecko's own, from CoinGecko's CDN. Ranking it higher
    // would hand back the same picture through a second-hand host that lags when
    // the original changes. Its worth is the 990 tokens nothing else covers and
    // the 106 chains it reaches, and it delivers both from here — rank decides
    // contested tokens only, never coverage.
    //
    // NEAR Intents carries no artwork at all, so its position affects only where
    // its 84 tokens fall in a list.
    relay: relayCollector,
    // deBridge brings the most artwork nothing else here has - 4,139 tokens
    // across the seven largest chains, 27% of what it carries - and it ranks
    // below CoinGecko all the same. Its logos sit on its own store, which reads
    // as first-hand until the records are opened: 80% of them carry a coingecko
    // tag, so the picture is CoinGecko's, re-hosted. Self-hosted is a fact about
    // an address, not about where a picture came from. Its worth is the coverage,
    // and rank has never decided coverage.
    debridge: debridgeCollector,
    // NEAR Intents settles a small, deliberate set - 84 tokens over 13 Ethereum
    // Virtual Machine chains - and carries no artwork for any of them, so it
    // ranks below the two aggregators that do. What it contributes is the fact
    // of being settleable, which no other source here states.
    'near-intents': nearIntentsCollector,
    // Broad metadata source (name/symbol/decimals plus a logo where one exists) from
    // the ethereum-lists/tokens repository. Kept near the bottom because it is not an
    // authoritative logo source, so every curated provider above must outrank it when
    // they cover the same token; only the pure network-icon fallbacks sit lower.
    'ethereum-lists': ethereumListsCollector,
    // Network artwork from 0xa3k5/web3icons, matched to an existing network by
    // caip2id alone (never by name — see web3icons.ts). Ranked below ethereum-lists
    // because it is a general-purpose icon set rather than a source a chain
    // publishes about itself, but above the two generic icon sets below it because
    // it is actively maintained, mostly vector, and carries real chain identifiers
    // instead of guessing from names.
    web3icons: web3iconsCollector,
    'cryptocurrency-icons': cryptocurrencyIconsCollector,
    // Broadest, lowest-priority network-icon source: fills eip155 chains no
    // curated provider covers. Kept last so any chain-specific logo outranks it.
    'solana-metadata': solanaMetadataCollector,
    chainlist: chainlistCollector,
  }
}

export const collectables = _.memoize(buildCollectables)

/**
 * Type definition for collectors to adhere to
 */
export type Collectable = CollectableKey
