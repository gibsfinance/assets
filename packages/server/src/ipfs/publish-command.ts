/**
 * @module ipfs/publish-command
 * The `ipfs` command line. Today it has one command, `publish-lists`.
 *
 *   ipfs publish-lists [--no-dry-run] [--concurrency <n>] [--provider <key>] [--list <key>]
 *
 * A run is a dry run unless `--no-dry-run` is given. A dry run changes nothing and reports what a real
 * run would do. The summary prints as JSON. The exit code is 0 when every step worked, 1 when a pin,
 * an unpin or a setting failed (the rest of the run still finishes), and 2 for a bad command line.
 *
 * `bin/ipfs.ts` hands `process.argv` here and supplies the real dependencies. Tests pass fakes.
 */
import { parseArgs } from 'node:util'
import type { PublishListsSummary } from './publish-lists'
import { IpfsSettingError, readIpfsSettings, type IpfsSettings, type IpfsSettingsEnvironment } from './settings'

/** The options one run takes from the command line. */
export type PublishArguments = {
  dryRun: boolean
  concurrency: number
  providerKey?: string
  listKey?: string
}

/** What the command hands the real publisher. */
export type PublishRun = PublishArguments & { settings: IpfsSettings }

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
}

/** The result of reading the command line. */
export type ParsedPublishArguments = { ok: true; options: PublishArguments } | { ok: false; message: string }

/** Exit codes. */
export const EXIT_OK = 0
export const EXIT_FAILED = 1
export const EXIT_USAGE = 2

const USAGE = 'usage: ipfs publish-lists [--no-dry-run] [--concurrency <n>] [--provider <key>] [--list <key>]'

/**
 * Reads the arguments that follow `publish-lists`.
 *
 * @param args The arguments after the command name.
 * @returns The options, or a message for the operator.
 */
export function parsePublishArguments(args: readonly string[]): ParsedPublishArguments {
  let values: Record<string, string | boolean | undefined>
  try {
    values = parseArgs({
      args: [...args],
      options: {
        'no-dry-run': { type: 'boolean' },
        concurrency: { type: 'string' },
        provider: { type: 'string' },
        list: { type: 'string' },
      },
      strict: true,
      allowPositionals: false,
    }).values
  } catch (error) {
    // util.parseArgs throws only Error objects, so the message is always text.
    return { ok: false, message: `${(error as Error).message}\n${USAGE}` }
  }
  const concurrency = values.concurrency === undefined ? 1 : Number(values.concurrency)
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    return { ok: false, message: '--concurrency needs a whole number of at least one' }
  }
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
 * Runs the command.
 *
 * @param argv The arguments after the program name, such as `['publish-lists', '--no-dry-run']`.
 * @param dependencies See {@link IpfsCommandDependencies}.
 * @returns The exit code.
 * @throws Any error other than a settings error, which the caller reports.
 */
export async function runIpfsCommand(argv: readonly string[], dependencies: IpfsCommandDependencies): Promise<number> {
  const { output } = dependencies
  const [command, ...rest] = argv
  if (command !== 'publish-lists') {
    output.printError(USAGE)
    return EXIT_USAGE
  }
  const parsed = parsePublishArguments(rest)
  if (!parsed.ok) {
    output.printError(parsed.message)
    return EXIT_USAGE
  }
  try {
    const summary = await dependencies.publish({
      ...parsed.options,
      settings: readIpfsSettings(dependencies.environment),
    })
    output.print(JSON.stringify(summary, null, 2))
    return summary.failures.length === 0 ? EXIT_OK : EXIT_FAILED
  } catch (error) {
    if (error instanceof IpfsSettingError) {
      output.printError(error.message)
      return EXIT_FAILED
    }
    throw error
  }
}
