/**
 * Operator command for IPFS publishing: `publish-lists`.
 * See `ipfs/publish-command.ts` for the options and exit codes. This file only wires the real
 * dependencies to the process: the Pinata client, the image store, the database, and the clock.
 *
 *   node --import ./src/bin/register-hooks.ts ./src/bin/ipfs.ts publish-lists [options]
 */
import { createPinningClient } from '../image-store/ipfs'
import { getImageStore } from '../image-store'
import { closeDb } from '../db/drizzle'
import { createPacer } from '../ipfs/pacer'
import { publishListSnapshots } from '../ipfs/publish-lists'
import { createPublishRepository } from '../ipfs/publish-repository'
import { runIpfsCommand, type PublishRun } from '../ipfs/publish-command'
import { requirePinataToken } from '../ipfs/settings'

/** Runs one publish with the real Pinata client, store, database and clock. */
const publish = async ({ settings, dryRun, concurrency, providerKey, listKey }: PublishRun) => {
  const pinataToken = dryRun ? undefined : requirePinataToken(settings)
  return publishListSnapshots({
    dryRun,
    concurrency,
    providerKey,
    listKey,
    logoBaseUrl: settings.publicBaseUrl,
    repository: createPublishRepository(),
    pinning: createPinningClient({ flavor: 'pinata', apiUrl: settings.pinataApiUrl, token: pinataToken }),
    store: { put: (bytes) => getImageStore().put(bytes) },
    pacer: createPacer({ requestsPerMinute: settings.requestsPerMinute }),
    now: Date.now,
  })
}

runIpfsCommand(process.argv.slice(2), {
  environment: process.env,
  output: { print: (text) => console.log(text), printError: (text) => console.error(text) },
  publish,
})
  .then(async (exitCode) => {
    await closeDb()
    process.exitCode = exitCode
  })
  .catch(async (error: unknown) => {
    console.error(error)
    await closeDb().catch(() => undefined)
    process.exitCode = 1
  })
