import { describe, expect, it, vi } from 'vitest'
import { IpfsSettingError } from './settings'
import {
  EXIT_FAILED,
  EXIT_OK,
  EXIT_USAGE,
  parsePublishArguments,
  runIpfsCommand,
  type PublishRun,
} from './publish-command'
import type { PublishListsSummary } from './publish-lists'

const emptySummary = (overrides: Partial<PublishListsSummary> = {}): PublishListsSummary => ({
  dryRun: true,
  listsConsidered: 0,
  alreadyPublished: 0,
  newSnapshots: 0,
  unpinnedSnapshots: 0,
  failures: [],
  ...overrides,
})

const collectingOutput = () => {
  const printed: string[] = []
  const errors: string[] = []
  return {
    output: { print: (text: string) => printed.push(text), printError: (text: string) => errors.push(text) },
    printed,
    errors,
  }
}

describe('parsePublishArguments', () => {
  it('is a dry run with one worker and no filter by default', () => {
    expect(parsePublishArguments([])).toEqual({
      ok: true,
      options: { dryRun: true, concurrency: 1, providerKey: undefined, listKey: undefined },
    })
  })

  it('reads every option', () => {
    expect(
      parsePublishArguments(['--no-dry-run', '--concurrency', '3', '--provider', 'example', '--list', 'main']),
    ).toEqual({ ok: true, options: { dryRun: false, concurrency: 3, providerKey: 'example', listKey: 'main' } })
  })

  it('refuses an unknown option, and a concurrency that is not a whole number of at least one', () => {
    expect(parsePublishArguments(['--sometimes'])).toMatchObject({ ok: false })
    expect(parsePublishArguments(['--concurrency', '0'])).toEqual({
      ok: false,
      message: '--concurrency needs a whole number of at least one',
    })
    expect(parsePublishArguments(['--concurrency', 'two'])).toMatchObject({ ok: false })
  })

  it('refuses a positional argument', () => {
    expect(parsePublishArguments(['stray'])).toMatchObject({ ok: false })
  })
})

describe('runIpfsCommand', () => {
  it('runs publish-lists with the settings from the environment, and prints the summary', async () => {
    const { output, printed } = collectingOutput()
    const publish = vi.fn(async (_run: PublishRun) => emptySummary({ newSnapshots: 2 }))
    const code = await runIpfsCommand(['publish-lists', '--no-dry-run'], {
      environment: { IPFS_PUBLISH_PINATA_TOKEN: 'secret' },
      output,
      publish,
    })
    expect(code).toBe(EXIT_OK)
    expect(publish.mock.calls[0][0]).toMatchObject({
      dryRun: false,
      concurrency: 1,
      settings: { pinataToken: 'secret', requestsPerMinute: 120 },
    })
    expect(JSON.parse(printed[0])).toMatchObject({ newSnapshots: 2 })
  })

  it('exits 1 when any step failed, after the summary is printed', async () => {
    const { output, printed } = collectingOutput()
    const code = await runIpfsCommand(['publish-lists'], {
      environment: {},
      output,
      publish: async () => emptySummary({ failures: [{ target: 'example/main', message: 'down' }] }),
    })
    expect(code).toBe(EXIT_FAILED)
    expect(printed).toHaveLength(1)
  })

  it('exits 1 with one line that names a missing setting', async () => {
    const { output, errors } = collectingOutput()
    const code = await runIpfsCommand(['publish-lists', '--no-dry-run'], {
      environment: {},
      output,
      publish: async () => {
        throw new IpfsSettingError('IPFS_PUBLISH_PINATA_TOKEN', 'IPFS_PUBLISH_PINATA_TOKEN is not set.')
      },
    })
    expect(code).toBe(EXIT_FAILED)
    expect(errors).toEqual(['IPFS_PUBLISH_PINATA_TOKEN is not set.'])
  })

  it('lets any other error through to the caller', async () => {
    const { output } = collectingOutput()
    await expect(
      runIpfsCommand(['publish-lists'], {
        environment: {},
        output,
        publish: async () => {
          throw new Error('database unreachable')
        },
      }),
    ).rejects.toThrow('database unreachable')
  })

  it('answers a command it does not know with the usage line', async () => {
    const { output, errors } = collectingOutput()
    const publish = vi.fn(async () => emptySummary())
    expect(await runIpfsCommand(['publish-everything'], { environment: {}, output, publish })).toBe(EXIT_USAGE)
    expect(errors[0]).toContain('usage: ipfs publish-lists')
    expect(publish).not.toHaveBeenCalled()
  })

  it('answers a bad option with the reason and the usage line', async () => {
    const { output, errors } = collectingOutput()
    const publish = vi.fn(async () => emptySummary())
    expect(await runIpfsCommand(['publish-lists', '--bogus'], { environment: {}, output, publish })).toBe(EXIT_USAGE)
    expect(errors[0]).toContain('usage: ipfs publish-lists')
    expect(publish).not.toHaveBeenCalled()
  })
})
