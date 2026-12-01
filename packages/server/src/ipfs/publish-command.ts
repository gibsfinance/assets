/**
 * @module ipfs/publish-command
 * The `ipfs` command line. Three commands:
 *
 *   ipfs publish-lists [--no-dry-run] [--concurrency <n>] [--provider <key>] [--list <key>]
 *   ipfs publish-images [--no-dry-run] [--limit <n>]
 *   ipfs unpin-orphans [--no-dry-run]
 *
 * A run is a dry run unless `--no-dry-run` is given. A dry run changes nothing and reports what a real
 * run would do. The summary prints as JSON. The exit code is 0 when every step worked, 1 when a pin,
 * an unpin or a setting failed (the rest of the run still finishes), 2 for a bad command line, and 3
 * when another publishing run holds the lock (see `ipfs/publish-lock.ts`). A run that is not a dry run
 * takes the lock and never waits for it.
 *
 * `bin/ipfs.ts` hands `process.argv` here and supplies the real dependencies. Tests pass fakes.
 */
import { parseArgs, type ParseArgsConfig } from 'node:util'
import type { ImagePublishSummary } from './publish-images'
import type { PublishListsSummary } from './publish-lists'
import type { UnpinOrphansSummary } from './unpin-orphans'
import { IpfsSettingError, readIpfsSettings, type IpfsSettings, type IpfsSettingsEnvironment } from './settings'
import { withPublishingLock, type PublishingLockProvider } from './publish-lock'

/** The options one publish-lists run takes from the command line. */
export type PublishArguments = {
  dryRun: boolean
  concurrency: number
  providerKey?: string
  listKey?: string
}

/** The options one publish-images run takes from the command line. */
export type PublishImagesArguments = { dryRun: boolean; limit?: number }

/** The options one unpin-orphans run takes from the command line. */
export type UnpinOrphansArguments = { dryRun: boolean }

/** What the command hands the real publisher. */
export type PublishRun = PublishArguments & { settings: IpfsSettings }
export type PublishImagesRun = PublishImagesArguments & { settings: IpfsSettings }
export type UnpinOrphansRun = UnpinOrphansArguments & { settings: IpfsSettings }

/** Where the command's output goes. Tests collect it. */
export type IpfsCommandOutput = {
  print: (text: string) => void
  printError: (text: string) => void
}

/** The dependencies of one command run. */
export type IpfsCommandDependencies = {
  environment: IpfsSettingsEnvironment
  output: IpfsCommandOutput
  publish: (run: PublishRun) => Promise<PublishListsSummary>
  publishImages: (run: PublishImagesRun) => Promise<ImagePublishSummary>
  unpinOrphans: (run: UnpinOrphansRun) => Promise<UnpinOrphansSummary>
  /** Opens the session that holds the publishing lock. Only runs that are not dry runs take it. */
  publishingLock: PublishingLockProvider
}

/** The result of reading a command's arguments. */
export type ParsedArguments<Options> = { ok: true; options: Options } | { ok: false; message: string }

/** The result of reading the publish-lists arguments. */
export type ParsedPublishArguments = ParsedArguments<PublishArguments>

/** Exit codes. */
export const EXIT_OK = 0
export const EXIT_FAILED = 1
export const EXIT_USAGE = 2
/** Another IPFS publishing run holds the lock. Nothing was published by this run. */
export const EXIT_LOCKED = 3

/** The line printed to the error output when the lock is held. */
export const LOCKED_MESSAGE = 'another IPFS publishing run is in progress'

const USAGE =
  'usage: ipfs publish-lists [--no-dry-run] [--concurrency <n>] [--provider <key>] [--list <key>]\n' +
  '       ipfs publish-images [--no-dry-run] [--limit <n>]\n' +
  '       ipfs unpin-orphans [--no-dry-run]'

/** Reads a whole number of at least one, or returns null. */
const wholeNumberAtLeastOne = (text: string): number | null => {
  const value = Number(text)
  return Number.isInteger(value) && value >= 1 ? value : null
}

/**
 * Reads the arguments that follow a command name, with the flags the command accepts.
 *
 * @param args The arguments after the command name.
 * @param options The flags the command accepts, as `util.parseArgs` takes them.
 * @returns The parsed values, or a message for the operator.
 */
const parseFlags = (
  args: readonly string[],
  options: NonNullable<ParseArgsConfig['options']>,
): ParsedArguments<Record<string, string | boolean | (string | boolean)[] | undefined>> => {
  try {
    const { values } = parseArgs({ args: [...args], options, strict: true, allowPositionals: false })
    return { ok: true, options: values }
  } catch (error) {
    // util.parseArgs throws only Error objects, so the message is always text.
    return { ok: false, message: (error as Error).message }
  }
}

/**
 * Reads the arguments that follow `publish-lists`.
 *
 * @param args The arguments after the command name.
 * @returns The options, or a message for the operator.
 */
export function parsePublishArguments(args: readonly string[]): ParsedPublishArguments {
  const parsed = parseFlags(args, {
    'no-dry-run': { type: 'boolean' },
    concurrency: { type: 'string' },
    provider: { type: 'string' },
    list: { type: 'string' },
  })
  if (!parsed.ok) return { ok: false, message: `${parsed.message}\n${USAGE}` }
  const { values } = { values: parsed.options }
  const concurrency = values.concurrency === undefined ? 1 : wholeNumberAtLeastOne(values.concurrency as string)
  if (concurrency === null) return { ok: false, message: '--concurrency needs a whole number of at least one' }
  return {
    ok: true,
    options: {
      dryRun: values['no-dry-run'] !== true,
      concurrency,
      providerKey: values.provider as string | undefined,
      listKey: values.list as string | undefined,
    },
  }
}

/**
 * Reads the arguments that follow `publish-images`.
 *
 * @param args The arguments after the command name.
 * @returns The options, or a message for the operator.
 */
export function parsePublishImagesArguments(args: readonly string[]): ParsedArguments<PublishImagesArguments> {
  const parsed = parseFlags(args, { 'no-dry-run': { type: 'boolean' }, limit: { type: 'string' } })
  if (!parsed.ok) return { ok: false, message: `${parsed.message}\n${USAGE}` }
  const dryRun = parsed.options['no-dry-run'] !== true
  const limitText = parsed.options.limit
  if (limitText === undefined) return { ok: true, options: { dryRun } }
  const limit = wholeNumberAtLeastOne(limitText as string)
  if (limit === null) return { ok: false, message: '--limit needs a whole number of at least one' }
  return { ok: true, options: { dryRun, limit } }
}

/**
 * Reads the arguments that follow `unpin-orphans`.
 *
 * @param args The arguments after the command name.
 * @returns The options, or a message for the operator.
 */
export function parseUnpinOrphansArguments(args: readonly string[]): ParsedArguments<UnpinOrphansArguments> {
  const parsed = parseFlags(args, { 'no-dry-run': { type: 'boolean' } })
  if (!parsed.ok) return { ok: false, message: `${parsed.message}\n${USAGE}` }
  return { ok: true, options: { dryRun: parsed.options['no-dry-run'] !== true } }
}

/**
 * Prints a run's summary and returns the exit code it earns.
 *
 * @returns 0 when the summary has no failures, otherwise 1.
 */
const reportSummary = (summary: { failures: readonly unknown[] }, output: IpfsCommandOutput): number => {
  output.print(JSON.stringify(summary, null, 2))
  return summary.failures.length === 0 ? EXIT_OK : EXIT_FAILED
}

/**
 * Parses the arguments, reads the settings, runs the command under the publishing lock, and prints
 * the summary. A dry run changes nothing, so it runs without the lock.
 *
 * @returns The exit code.
 */
const runParsed = async <Options extends { dryRun: boolean }, Summary extends { failures: readonly unknown[] }>(
  args: readonly string[],
  parse: (args: readonly string[]) => ParsedArguments<Options>,
  dependencies: Pick<IpfsCommandDependencies, 'environment' | 'output' | 'publishingLock'>,
  run: (run: Options & { settings: IpfsSettings }) => Promise<Summary>,
): Promise<number> => {
  const { output, environment, publishingLock } = dependencies
  const parsed = parse(args)
  if (!parsed.ok) {
    output.printError(parsed.message)
    return EXIT_USAGE
  }
  const options = parsed.options
  const runWithSettings = (): Promise<Summary> => run({ ...options, settings: readIpfsSettings(environment) })
  try {
    if (options.dryRun) return reportSummary(await runWithSettings(), output)
    const outcome = await withPublishingLock(publishingLock, runWithSettings)
    if (!outcome.acquired) {
      output.printError(LOCKED_MESSAGE)
      output.print(JSON.stringify({ skipped: 'locked' }))
      return EXIT_LOCKED
    }
    return reportSummary(outcome.result, output)
  } catch (error) {
    if (error instanceof IpfsSettingError) {
      output.printError(error.message)
      return EXIT_FAILED
    }
    throw error
  }
}

/**
 * Runs the command.
 *
 * @param argv The arguments after the program name, such as `['publish-lists', '--no-dry-run']`.
 * @param dependencies See {@link IpfsCommandDependencies}.
 * @returns The exit code.
 * @throws Any error other than a settings error, which the caller reports.
 */
export async function runIpfsCommand(argv: readonly string[], dependencies: IpfsCommandDependencies): Promise<number> {
  const [command, ...rest] = argv
  if (command === 'publish-lists') return runParsed(rest, parsePublishArguments, dependencies, dependencies.publish)
  if (command === 'publish-images') {
    return runParsed(rest, parsePublishImagesArguments, dependencies, dependencies.publishImages)
  }
  if (command === 'unpin-orphans') {
    return runParsed(rest, parseUnpinOrphansArguments, dependencies, dependencies.unpinOrphans)
  }
  dependencies.output.printError(USAGE)
  return EXIT_USAGE
}
