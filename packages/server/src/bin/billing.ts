/**
 * Operator command for paid top-ups: `list` shows the open authorisations, `apply` resolves them.
 * `apply` is a dry run unless `--no-dry-run` is passed. The contract read needs `BILLING_RPC_URL`, and only
 * when an open authorisation needs checking.
 *
 *   node --import ./src/bin/register-hooks.ts ./src/bin/billing.ts list
 *   node --import ./src/bin/register-hooks.ts ./src/bin/billing.ts apply --no-dry-run
 */
import { createPublicClient, http } from 'viem'
import { authorizationStateRequest } from '../billing/authorization-state'
import { runPendingCreditCommand } from '../billing/pending-command'
import { getProductionBillingStore } from '../billing/postgres-store'
import { closeDb } from '../db/drizzle'

/** Reads the token contract through the RPC address in `BILLING_RPC_URL`. Fails only when a check is asked for. */
const authorizationUsed = async (key: Parameters<typeof authorizationStateRequest>[0]): Promise<boolean> => {
  const rpcUrl = process.env.BILLING_RPC_URL
  if (!rpcUrl) throw new Error('BILLING_RPC_URL is required to check an open authorisation')
  const client = createPublicClient({ transport: http(rpcUrl) })
  return (await client.readContract(authorizationStateRequest(key))) as boolean
}

getProductionBillingStore()
  .then((store) =>
    runPendingCreditCommand({
      argv: process.argv.slice(2),
      store,
      now: new Date(),
      authorizationUsed,
      print: console.log,
    }),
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
