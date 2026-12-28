/**
 * @module item-image/item-store-command
 * The operator command for stored item pictures: `pin`, `unpin` and `list`. `bin/item-store.ts` wires it to the
 * process; the store does the work.
 *
 *   pin <chainId> <address> [--note <text>]   store every picture of the contract, never evicted
 *   unpin <chainId> <address>                 the contract's stored pictures become hot again
 *   list                                      the pinned contracts
 */
import type { FollowProgressRow } from './follow-storage'
import type { ItemStore } from './item-store'

/** Where the command prints. */
export interface ItemStoreCommandOutput {
  print: (text: string) => void
  printError: (text: string) => void
}

/** The parts of the store the command uses. */
export type ItemStoreAdministration = Pick<ItemStore, 'pinContract' | 'unpinContract' | 'listPinnedContracts'> & {
  listFollowProgress: () => Promise<FollowProgressRow[]>
}

/**
 * Where a pin came from: the configuration setting, an operator's `pin`, or an account.
 *
 * @param pin The pin's configuration flag and owner.
 * @returns `configuration`, `manual` (owner null) or `account`.
 */
export function pinSource(pin: {
  fromConfiguration: boolean
  ownerId: string | null
}): 'configuration' | 'manual' | 'account' {
  if (pin.fromConfiguration) return 'configuration'
  return pin.ownerId === null ? 'manual' : 'account'
}

/** A command line that was read. `usage` names what was wrong. */
export type ItemStoreCommand =
  | { kind: 'pin'; chainId: number; contract: string; note: string | null }
  | { kind: 'unpin'; chainId: number; contract: string }
  | { kind: 'list' }
  | { kind: 'usage'; message: string }

const USAGE = 'usage: item-store pin <chainId> <address> [--note <text>] | unpin <chainId> <address> | list'
const CHAIN_ID = /^[1-9]\d*$/
const ADDRESS = /^0x[0-9a-fA-F]{40}$/

/**
 * Read a command line. Nothing is written; a wrong line becomes a `usage` command.
 *
 * @param args The arguments after the program name.
 * @returns The command.
 */
export function parseItemStoreCommand(args: readonly string[]): ItemStoreCommand {
  const [verb, chainText, address, ...rest] = args
  if (verb === 'list' && args.length === 1) return { kind: 'list' }
  if (verb !== 'pin' && verb !== 'unpin') return { kind: 'usage', message: USAGE }
  if (chainText === undefined || !CHAIN_ID.test(chainText))
    return { kind: 'usage', message: 'the chain id must be a whole number' }
  if (address === undefined || !ADDRESS.test(address)) {
    return { kind: 'usage', message: 'the contract address must be 0x followed by 40 hexadecimal characters' }
  }
  const target = { chainId: Number(chainText), contract: address.toLowerCase() }
  if (verb === 'unpin') return rest.length === 0 ? { kind: 'unpin', ...target } : { kind: 'usage', message: USAGE }
  if (rest.length === 0) return { kind: 'pin', ...target, note: null }
  const [flag, note, ...extra] = rest
  if (flag !== '--note' || note === undefined || extra.length > 0) return { kind: 'usage', message: USAGE }
  return { kind: 'pin', ...target, note }
}

/**
 * Run one command line against the store.
 *
 * @param args The arguments after the program name.
 * @param output Where the result and any error go.
 * @param administration The store.
 * @returns The exit code: 0 done, 2 a wrong command line.
 */
export async function runItemStoreCommand(
  args: readonly string[],
  output: ItemStoreCommandOutput,
  administration: ItemStoreAdministration,
): Promise<number> {
  const command = parseItemStoreCommand(args)
  if (command.kind === 'usage') {
    output.printError(command.message)
    return 2
  }
  if (command.kind === 'list') {
    const pinned = await administration.listPinnedContracts()
    const progress = new Map(
      (await administration.listFollowProgress()).map((row) => [`${row.chainId}:${row.contract}`, row.cursor]),
    )
    for (const row of pinned) {
      const source = pinSource(row)
      output.print(`${row.chainId} ${row.contract} ${row.pinnedAt.toISOString()} ${source} ${row.note ?? ''}`.trimEnd())
      const cursor = progress.get(`${row.chainId}:${row.contract}`)
      if (cursor !== undefined) output.print(`  prewarm: next index ${cursor}`)
    }
    return 0
  }
  if (command.kind === 'pin') {
    await administration.pinContract({ chainId: command.chainId, contract: command.contract, note: command.note })
    output.print(`pinned ${command.chainId} ${command.contract}`)
    return 0
  }
  const demoted = await administration.unpinContract({ chainId: command.chainId, contract: command.contract })
  output.print(`unpinned ${command.chainId} ${command.contract}; ${demoted} stored picture(s) are now hot`)
  return 0
}
