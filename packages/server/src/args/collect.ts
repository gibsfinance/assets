import { parse } from './utils'
import _ from 'lodash'

import { type Collectable, allCollectables } from '../collect/collectables'
import type { ImageModeParam } from '../types'
import { imageMode } from '../db/tables'
import config from '../../config'

/**
 * RPC configuration helper for chain endpoints
 * @param chain The chain name for documentation
 * @return Yargs option configuration object
 */
const rpc = (chain: string, defaultUrl?: string) => {
  return {
    type: 'array',
    describe: `the rpc url for ${chain}`,
    required: false,
    default: defaultUrl ? [defaultUrl] : [],
    coerce: (val: string[]) => val.flatMap((v) => v.split(',')),
  } as const
}

/**
 * Main collection configuration parser
 * @return Parsed and validated configuration object
 */
export const collect = _.memoize(() => {
  const argv = parse('collect', {
    providers: {
      type: 'array',
      describe: 'a list of providers to collect',
      required: false,
      coerce: (vals: string[]) => vals.flatMap((v) => v.split(',')),
    },
    mode: {
      type: 'string',
      describe: 'how to link and treat images - should they be saved or simply linked to',
      required: false,
      default: 'mixed',
      choices: ['mixed', 'save', 'link'],
    },
    logger: {
      type: 'string',
      describe: 'the logger to use',
      required: false,
      default: 'terminal',
      choices: ['terminal', 'pretty', 'raw'],
    },
    concurrency: {
      type: 'number',
      describe: 'max providers to run in parallel',
      required: false,
      default: config.concurrency.providers,
    },
    rpc1: rpc('ethereum', 'https://ethereum-rpc.publicnode.com'),
    rpc369: rpc('pulsechain', 'https://rpc.pulsechain.com'),
    rpc56: rpc('bsc'),
    rpc11155111: rpc('sepolia', 'https://ethereum-sepolia-rpc.publicnode.com'),
    rpc943: rpc('pulsechainv4', 'https://rpc.v4.testnet.pulsechain.com'),
    rpc8453: rpc('base'),
    rpc84532: rpc('base-sepolia'),
  })

  // because of the circular dependency, this is how this is currently done
  // get rid of the circular dependency and then you can get rid of this
  const explicitProviders = argv.providers
  const providers = explicitProviders?.length ? () => explicitProviders as Collectable[] : () => allCollectables()
  if (argv.mode === 'save') {
    // updateStatus({
    //   provider: 'system',
    //   message: '⚠️ Warning: saving all images - this could collect unwanted data',
    //   phase: 'setup',
    // })
  }
  // updateStatus({
  //   provider: 'system',
  //   message: '✨ Arguments parsed successfully!',
  //   phase: 'complete',
  // })
  return {
    providers,
    mode: argv.mode as ImageModeParam,
    logger: argv.logger,
    concurrency: argv.concurrency as number,
    rpc1: argv.rpc1,
    rpc369: argv.rpc369,
    rpc56: argv.rpc56,
    rpc11155111: argv.rpc11155111,
    rpc943: argv.rpc943,
    rpc8453: argv.rpc8453,
    rpc84532: argv.rpc84532,
  }
})

/**
 * Provider save mode checker
 * @param providerKey The provider to check
 * @return Boolean indicating if provider content should be saved
 */
// because pumptires is controlled by anyone, we don't want to save its bytes by default
// (link-only: a served image redirects to the source uri rather than storing untrusted content)
const defaultNotCollected = new Set<Collectable>(['pumptires'] as unknown as Collectable[])

export const checkShouldSave = _.memoize((providerKey: string) => {
  const { mode } = collect()
  if (mode === imageMode.SAVE) {
    return true
  } else if (mode === imageMode.LINK) {
    return false
  } else {
    return !defaultNotCollected.has(providerKey as Collectable)
  }
})
