/**
 * Operator command for stored item pictures: `pin`, `unpin` and `list`. See `item-image/item-store-command.ts`.
 *
 *   node --import ./src/bin/register-hooks.ts ./src/bin/item-store.ts pin <chainId> <address> [--note <text>]
 */
import { closeDb, getDrizzle } from '../db/drizzle'
import { listFollowProgress } from '../item-image/follow-storage'
import { itemStore } from '../item-image/item-store'
import { runItemStoreCommand } from '../item-image/item-store-command'

runItemStoreCommand(
  process.argv.slice(2),
  { print: console.log, printError: console.error },
  { ...itemStore(), listFollowProgress: () => listFollowProgress(getDrizzle()) },
)
  .then(async (exitCode) => {
    await closeDb()
    process.exitCode = exitCode
  })
  .catch(async (error: unknown) => {
    console.error(error)
    await closeDb().catch(() => undefined)
    process.exitCode = 1
  })
