/**
 * @module item-image/follow-config
 * Reads `ITEM_FOLLOWED_CONTRACTS`: the contracts this instance pins and keeps current without an account or a command.
 * Each entry is `<chainId>:<address>`, optionally with the `eip155-` chain prefix. A wrong entry throws here, so
 * start-up stops and the message names the setting and the entry.
 */

/** One contract to follow: its chain and its lowercase address. */
export interface FollowedContract {
  chainId: number
  contract: string
}

/** `<chainId>:<address>`, with an optional `eip155-` prefix on the chain. The chain id has no leading zero. */
const FOLLOWED_ENTRY = /^(?:eip155-)?([1-9]\d{0,9}):(0x[0-9a-fA-F]{40})$/

/**
 * Parses the setting. An empty or unset setting follows nothing. A repeated contract is kept once.
 *
 * @param text The raw setting value.
 * @returns The contracts, in the order first given.
 * @throws Error naming `ITEM_FOLLOWED_CONTRACTS` and the first entry that is not `<chainId>:<address>`.
 */
export function parseFollowedContracts(text: string | undefined): FollowedContract[] {
  if (text === undefined || text.trim() === '') return []
  const contracts = new Map<string, FollowedContract>()
  for (const raw of text.split(',')) {
    const entry = raw.trim()
    if (entry === '') continue
    const match = FOLLOWED_ENTRY.exec(entry)
    if (match === null) throw new Error(`ITEM_FOLLOWED_CONTRACTS: entry "${entry}" is not <chainId>:<address>`)
    const followed = { chainId: Number(match[1]), contract: match[2].toLowerCase() }
    contracts.set(`${followed.chainId}:${followed.contract}`, followed)
  }
  return [...contracts.values()]
}

/** Where {@link readFollowedContracts} writes its message and how it ends the process. Tests replace both. */
export interface FollowedContractsStartupOptions {
  /** Prints the message. Defaults to standard error. */
  report?: (message: string) => void
  /** Ends the process. Defaults to `process.exit`. */
  exit?: (code: number) => void
}

/**
 * Reads the setting at start-up. A bad entry prints one line that names the setting and the entry, then ends the
 * process, so the operator sees no stack trace.
 *
 * @param text The raw setting value.
 * @param options See {@link FollowedContractsStartupOptions}.
 * @returns The contracts, or an empty list after `exit` was called.
 */
export function readFollowedContracts(
  text: string | undefined,
  options: FollowedContractsStartupOptions = {},
): FollowedContract[] {
  const { report = (message) => console.error(message), exit = (code) => process.exit(code) } = options
  try {
    return parseFollowedContracts(text)
  } catch (error) {
    report((error as Error).message)
    exit(1)
    return []
  }
}
