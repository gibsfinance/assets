import promiseLimit from 'promise-limit'
import config from '../../config'
import * as utils from '../utils'
import { type Collectable, collectables } from '../collect/collectables'
import { loadSubmissionCollectors, updateSubmissionStatus } from './user-submissions'
import { terminalCounterTypes, terminalLogTypes, terminalRowTypes } from '../log/types'
import { failureLog } from '@gibs/utils'
import { forceRerender } from '../log/App'
import type { DiscoveryManifest } from './base-collector'
import { syncDefaultOrder, startPeriodicRefresh } from '../db/sync-order'
import { purgePlaceholderNetworkIcons, purgeUnreferencedPlaceholderImages } from '../db'
import { withListPublication } from '../db/publication'
import { getDrizzle } from '../db/drizzle'
import type { CollectPassResult } from './pass-record'
import { type FailureReason, failureReasonOf } from './failure-reason'
import { sql as dsql } from 'drizzle-orm'

const DEFAULT_PROVIDER_CONCURRENCY = config.concurrency.providers

/** Why each failed provider failed. One that fails discovery and then collection keeps the later reason. */
type ProviderFailures = Map<string, FailureReason>

/**
 * The pass result, as published. A submitted list (`user-*`) keeps its failure but not the reason: a stranger
 * chose that address, and the reason would tell them what this server can reach.
 */
const passResultOf = (failures: ProviderFailures): CollectPassResult => ({
  failedProviders: [...failures.keys()],
  failureReasons: Object.fromEntries([...failures].filter(([provider]) => !provider.startsWith('user-'))),
})

const checkOutstandingConnections = async (provider: string) => {
  const db = getDrizzle()
  const result = await db.execute<{
    pid: number
    state: string
    query: string
    xact_duration: string
  }>(dsql`
    SELECT pid, state, left(query, 80) as query, now() - xact_start as xact_duration
    FROM pg_stat_activity
    WHERE datname = current_database()
      AND pid != pg_backend_pid()
      AND state != 'idle'
  `)
  const activeRows = result.rows
  if (activeRows.length > 0) {
    failureLog('outstanding after %s: pg_active=%d', provider, activeRows.length)
    for (const row of activeRows) {
      failureLog('  pid=%d state=%s duration=%s query=%s', row.pid, row.state, row.xact_duration, row.query)
    }
  }
}

/**
 * Main collection function that orchestrates two-phase data collection:
 *   Phase 1 (discover): register providers + lists, collect manifests
 *   Order sync: persist default ordering from manifest data
 *   Phase 2 (collect): process tokens + images
 */
export const main = async (
  providers: Collectable[],
  logger = 'terminal',
  concurrency = DEFAULT_PROVIDER_CONCURRENCY,
): Promise<CollectPassResult> => {
  const c = collectables()

  // Merge in user-submitted list collectors
  try {
    const submissionCollectors = await loadSubmissionCollectors()
    for (const [key, collector] of Object.entries(submissionCollectors)) {
      if (!(key in c)) {
        ;(c as Record<string, typeof collector>)[key] = collector
        ;(providers as string[]).push(key)
      }
    }
  } catch (err) {
    failureLog('Failed to load submission collectors:', err)
  }

  // Ahead of the run rather than after it, so a chain whose icon slot is freed
  // here can be refilled by this same pass instead of waiting for the next one.
  try {
    const released = await purgePlaceholderNetworkIcons()
    if (released.length) {
      failureLog('released %d network icon slots holding upstream placeholders: %o', released.length, released)
    }
    // Second, and in this order: releasing the slots above is what leaves those
    // images unreferenced and therefore collectable on this same pass.
    const deleted = await purgeUnreferencedPlaceholderImages()
    if (deleted.length) {
      failureLog('deleted %d stored placeholder images nothing referenced', deleted.length)
    }
  } catch (err) {
    failureLog('Failed to purge placeholder images:', err)
  }

  const manifests = new Map<string, DiscoveryManifest>()

  if (logger === 'raw') {
    return rawTwoPhase(providers, c, manifests)
  }
  return terminalTwoPhase(providers, c, manifests, concurrency)
}

/**
 * Two-phase orchestration with raw console logging (sequential, for debugging)
 *
 * @returns The providers whose collection threw, and why.
 */
const rawTwoPhase = async (
  providers: Collectable[],
  c: ReturnType<typeof collectables>,
  manifests: Map<string, DiscoveryManifest>,
): Promise<CollectPassResult> => {
  const failures: ProviderFailures = new Map()
  // Phase 1: discover
  console.log(`Starting discovery for providers: ${providers.join(', ')}`)
  for (const provider of providers) {
    if (utils.controller.signal.aborted) {
      console.log(`Aborted, skipping discover for ${provider}`)
      continue
    }
    const collector = c[provider]
    if (!collector) {
      console.log(`No collector found for ${provider}, skipping`)
      continue
    }
    console.log(`Discovering ${provider}...`)
    const startTime = Date.now()
    try {
      const manifest = await collector.discover(utils.controller.signal)
      manifests.set(provider, manifest)
      const duration = ((Date.now() - startTime) / 1000).toFixed(1)
      console.log(`Discovered ${provider} in ${duration}s (${manifest.length} entries)`)
    } catch (err) {
      const duration = ((Date.now() - startTime) / 1000).toFixed(1)
      console.error(`Discovery failed for ${provider} after ${duration}s:`, err)
      failureLog('discover error %o %o', provider, err)
      failures.set(provider, failureReasonOf(err))
    }
  }

  // Order sync
  console.log('\nSyncing default order...')
  try {
    await syncDefaultOrder(providers, manifests)
    console.log('Default order synced')
  } catch (err) {
    console.error('Failed to sync default order:', err)
  }
  const stopRefresh = startPeriodicRefresh(providers, manifests)

  // Phase 2: collect
  console.log(`\nStarting collection for providers: ${providers.join(', ')}`)
  for (const provider of providers) {
    console.log(`\n=== Processing provider: ${provider} ===`)
    if (utils.controller.signal.aborted) {
      console.log(`Aborted, skipping ${provider}`)
      continue
    }
    const collector = c[provider]
    if (!collector) {
      console.log(`No collector found for ${provider}, skipping`)
      continue
    }
    console.log(`Starting collector for ${provider}`)
    const startTime = Date.now()
    try {
      // Publishes every list this collector wrote, once it has finished writing them all.
      // See ../db/publication — the collectors themselves say nothing about publication.
      await withListPublication(utils.controller.signal, () => collector.collect(utils.controller.signal))
      const duration = ((Date.now() - startTime) / 1000).toFixed(1)
      console.log(`Collector ${provider} completed successfully in ${duration}s`)
      if (provider.startsWith('user-')) {
        await updateSubmissionStatus(provider, { success: true })
      }
    } catch (err) {
      const duration = ((Date.now() - startTime) / 1000).toFixed(1)
      console.error(`Collector ${provider} failed after ${duration}s:`, err)
      failures.set(provider, failureReasonOf(err))
      failureLog('error %o %o', provider, err)
      failureLog('failed to collect', provider, (err as Error).message)
      if (provider.startsWith('user-')) {
        await updateSubmissionStatus(provider, { success: false })
      }
    }
    await checkOutstandingConnections(provider)
  }

  // Final sync + cleanup
  try {
    await syncDefaultOrder(providers, manifests)
  } catch (err) {
    console.error('Final order sync failed:', err)
  }
  stopRefresh()
  console.log('\nAll providers completed!')
  // A provider that fails discovery and then collection is still one failed provider.
  return passResultOf(failures)
}

/**
 * Two-phase orchestration with terminal UI logging (concurrent)
 */
const terminalTwoPhase = async (
  providers: Collectable[],
  c: ReturnType<typeof collectables>,
  manifests: Map<string, DiscoveryManifest>,
  concurrency: number,
): Promise<CollectPassResult> => {
  const failures: ProviderFailures = new Map()
  const limit = promiseLimit<Collectable>(concurrency)
  utils.terminalRow.update({
    id: 'collect',
    type: terminalRowTypes.SUMMARY,
  })
  utils.terminalRow.createCounter(terminalCounterTypes.PROVIDER)
  utils.terminalRow.incrementTotal(terminalCounterTypes.PROVIDER, new Set(providers))

  // Phase 1: discover (concurrent)
  await limit.map(providers, async (provider) => {
    if (utils.controller.signal.aborted) return
    const collector = c[provider]
    if (!collector) return

    try {
      const manifest = await collector.discover(utils.controller.signal)
      manifests.set(provider, manifest)
    } catch (err) {
      console.error(`[${provider}] discover failed:`, (err as Error).message)
      failureLog('discover error %o %o', provider, err)
      failures.set(provider, failureReasonOf(err))
    }
  })

  // Order sync
  try {
    await syncDefaultOrder(providers, manifests)
  } catch (err) {
    failureLog('order sync error %o', err)
  }
  const stopRefresh = startPeriodicRefresh(providers, manifests)

  // Phase 2: collect (concurrent)
  await limit.map(providers, async (provider) => {
    if (utils.controller.signal.aborted) return
    const collector = c[provider]
    if (!collector) {
      utils.terminalRow.increment('skipped', provider)
    } else {
      utils.terminalRow.increment('running', provider)
      try {
        // See the raw path above, and ../db/publication.
        await withListPublication(utils.controller.signal, () => collector.collect(utils.controller.signal))
        utils.terminalRow.increment('success', provider)
        if (provider.startsWith('user-')) {
          await updateSubmissionStatus(provider, { success: true })
        }
      } catch (err) {
        console.error(`[${provider}] collection failed:`, (err as Error).message)
        failures.set(provider, failureReasonOf(err))
        failureLog('error %o %o', provider, err)
        utils.terminalRow.increment(terminalLogTypes.EROR, provider)
        failureLog('failed to collect', provider, (err as Error).message)
        if (provider.startsWith('user-')) {
          await updateSubmissionStatus(provider, { success: false })
        }
      }
      if (concurrency === 1) {
        await checkOutstandingConnections(provider)
      }
      utils.terminalRow.decrement('running', provider)
    }
    utils.terminalRow.increment(terminalCounterTypes.PROVIDER, provider)
  })

  // Final sync + cleanup
  try {
    await syncDefaultOrder(providers, manifests)
  } catch (err) {
    failureLog('final order sync error %o', err)
  }
  stopRefresh()

  utils.terminalRow.complete()
  forceRerender()
  // A provider that fails discovery and then collection is still one failed provider.
  return passResultOf(failures)
}
