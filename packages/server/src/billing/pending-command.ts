/**
 * @module billing/pending-command
 * The pending-credit command line. `list` shows the paid authorisations not yet credited or expired. `apply`
 * resolves them: it credits settled rows, and expires pending rows the chain never used. `apply` is a dry run
 * unless `--no-dry-run` is passed, because it moves credit onto accounts.
 * `bin/billing.ts` only hands `process.argv` to {@link runPendingCreditCommand} and sets the exit code from it.
 */
import { resolvePendingCredits, type ResolvedPendingCredit } from './pending-credit'
import type { AuthorizationKey, BillingStore, PendingCredit } from './store'

const USAGE = 'usage: billing list | billing apply [--no-dry-run]'
const MICRO_DOLLARS_PER_DOLLAR = 1_000_000

/** One line per open authorisation: status, chain, transaction hash (or none), payer, and the dollars. */
const describeCredit = (credit: PendingCredit): string =>
  [
    credit.status,
    credit.chain,
    credit.transactionHash ?? 'no-hash',
    credit.payer,
    credit.walletAddress,
    `$${(credit.amountMicroDollars / MICRO_DOLLARS_PER_DOLLAR).toFixed(2)}`,
  ].join(' ')

/**
 * Runs one pending-credit command.
 *
 * @param input.argv - The arguments after the program name, such as `['apply', '--no-dry-run']`.
 * @param input.store - The billing storage.
 * @param input.now - The time recorded on each credited row.
 * @param input.authorizationUsed - Asks the token contract whether an authorisation was used.
 * @param input.print - Receives each output line.
 * @returns The process exit code: 0 on success, 1 for an unknown command or any held authorisation.
 */
export const runPendingCreditCommand = async (input: {
  argv: string[]
  store: BillingStore
  now: Date
  authorizationUsed: (key: AuthorizationKey) => Promise<boolean>
  print: (text: string) => void
}): Promise<number> => {
  const [command, ...flags] = input.argv
  if (command === 'list') return listOpen(input)
  if (command === 'apply' && flags.includes('--no-dry-run')) return applyAll(input)
  if (command === 'apply') return dryRunApply(input)
  input.print(USAGE)
  return 1
}

/** Prints every open authorisation. Returns 0. */
const listOpen = async (input: { store: BillingStore; print: (text: string) => void }): Promise<number> => {
  const open = await input.store.listOpenPendingCredits()
  open.forEach((credit) => input.print(describeCredit(credit)))
  input.print(`${open.length} open`)
  return 0
}

/** Prints the open authorisations that `apply` would resolve, and writes nothing. Returns 0. */
const dryRunApply = async (input: { store: BillingStore; print: (text: string) => void }): Promise<number> => {
  await listOpen(input)
  input.print('dry run: nothing written; pass --no-dry-run to apply')
  return 0
}

/**
 * Resolves every open authorisation and prints what became of each. Returns 1 when any was held for a person.
 *
 * @param input - The storage, the time, the contract read and the output.
 */
const applyAll = async (input: {
  store: BillingStore
  now: Date
  authorizationUsed: (key: AuthorizationKey) => Promise<boolean>
  print: (text: string) => void
}): Promise<number> => {
  const resolved = await resolvePendingCredits(input)
  resolved.forEach((entry) => input.print(describeResolved(entry)))
  input.print(`resolved ${resolved.length}`)
  return resolved.some((entry) => entry.outcome === 'held') ? 1 : 0
}

/**
 * One line for a resolved authorisation: what was done, then the row it was done to.
 *
 * @param entry - The authorisation and its outcome.
 */
const describeResolved = (entry: ResolvedPendingCredit): string => `${entry.outcome} ${describeCredit(entry.credit)}`
