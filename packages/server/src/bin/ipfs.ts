/**
 * Operator command for IPFS publishing: `publish-lists`, `publish-images` and `unpin-orphans`.
 * See `ipfs/publish-command.ts` for the options and exit codes. The real dependencies are in
 * `bin/ipfs-publishers.ts`.
 *
 *   node --import ./src/bin/register-hooks.ts ./src/bin/ipfs.ts publish-images [options]
 */
import { closeDb } from '../db/drizzle'
import { runIpfsCommand } from '../ipfs/publish-command'
import {
  publishImagesWithSettings,
  publishListsWithSettings,
  publishingLock,
  unpinOrphansWithSettings,
} from './ipfs-publishers'

runIpfsCommand(process.argv.slice(2), {
  environment: process.env,
  output: { print: (text) => console.log(text), printError: (text) => console.error(text) },
  publish: publishListsWithSettings,
  publishImages: publishImagesWithSettings,
  unpinOrphans: unpinOrphansWithSettings,
  publishingLock,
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
