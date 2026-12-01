import { describe, expect, it, vi } from 'vitest'
import { IpfsSettingError } from './settings'
import {
  EXIT_FAILED,
  EXIT_LOCKED,
  EXIT_OK,
  LOCKED_MESSAGE,
  EXIT_USAGE,
  parsePublishArguments,
  runIpfsCommand,
  type IpfsCommandDependencies,
  type PublishRun,
} from './publish-command'
import type { PublishListsSummary } from './publish-lists'
import { freePublishingLock, heldPublishingLock } from './__testing__/publishing-lock-fakes'

/** Dependencies the publish-lists tests do not use. A call to either fails the test. */
const notCalled = () => Promise.reject(new Error('this command was not expected to run'))

/** Runs the command with the image and orphan commands stubbed, so each test passes only what it uses. */
const runCommand = (
  argv: readonly string[],
  dependencies: Pick<IpfsCommandDependencies, 'environment' | 'output' | 'publish'>,
) =>
  runIpfsCommand(argv, {
    publishImages: notCalled as never,
    unpinOrphans: notCalled as never,
    publishingLock: freePublishingLock,
    ...dependencies,
  })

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
    const code = await runCommand(['publish-lists', '--no-dry-run'], {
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
    const code = await runCommand(['publish-lists'], {
      environment: {},
      output,
      publish: async () => emptySummary({ failures: [{ target: 'example/main', message: 'down' }] }),
    })
    expect(code).toBe(EXIT_FAILED)
    expect(printed).toHaveLength(1)
  })

  it('exits 1 with one line that names a missing setting', async () => {
    const { output, errors } = collectingOutput()
    const code = await runCommand(['publish-lists', '--no-dry-run'], {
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
      runCommand(['publish-lists'], {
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
    expect(await runCommand(['publish-everything'], { environment: {}, output, publish })).toBe(EXIT_USAGE)
    expect(errors[0]).toContain('usage: ipfs publish-lists')
    expect(publish).not.toHaveBeenCalled()
  })

  it('answers a bad option with the reason and the usage line', async () => {
    const { output, errors } = collectingOutput()
    const publish = vi.fn(async () => emptySummary())
    expect(await runCommand(['publish-lists', '--bogus'], { environment: {}, output, publish })).toBe(EXIT_USAGE)
    expect(errors[0]).toContain('usage: ipfs publish-lists')
    expect(publish).not.toHaveBeenCalled()
  })
})

describe('publish-images and unpin-orphans commands', () => {
  const summary = {
    dryRun: true,
    imagesConsidered: 0,
    alreadyPublished: 0,
    newImages: 0,
    failures: [],
    notice: { outcome: 'none', cid: null, sha256: null, releasedPrevious: 0, failures: [] },
  }

  it('reads --limit and runs publish-images with the limit', async () => {
    const { output } = collectingOutput()
    const publishImages = vi.fn(async () => summary as never)
    const code = await runIpfsCommand(['publish-images', '--limit', '3', '--no-dry-run'], {
      environment: {},
      output,
      publish: notCalled as never,
      publishImages,
      unpinOrphans: notCalled as never,
      publishingLock: freePublishingLock,
    })
    expect(code).toBe(EXIT_OK)
    expect(publishImages).toHaveBeenCalledWith(expect.objectContaining({ dryRun: false, limit: 3 }))
  })

  it('runs publish-images without a limit in a dry run by default', async () => {
    const publishImages = vi.fn(async () => summary as never)
    await runIpfsCommand(['publish-images'], {
      environment: {},
      output: collectingOutput().output,
      publish: notCalled as never,
      publishImages,
      unpinOrphans: notCalled as never,
      publishingLock: freePublishingLock,
    })
    expect(publishImages).toHaveBeenCalledWith(expect.objectContaining({ dryRun: true }))
  })

  it('refuses a --limit that is not a whole number of at least one', async () => {
    const { output, errors } = collectingOutput()
    expect(
      await runIpfsCommand(['publish-images', '--limit', '0'], {
        environment: {},
        output,
        publish: notCalled as never,
        publishImages: notCalled as never,
        unpinOrphans: notCalled as never,
        publishingLock: freePublishingLock,
      }),
    ).toBe(EXIT_USAGE)
    expect(errors[0]).toContain('--limit needs a whole number')
  })

  it('refuses an unknown flag on publish-images', async () => {
    const { output, errors } = collectingOutput()
    expect(
      await runIpfsCommand(['publish-images', '--bogus'], {
        environment: {},
        output,
        publish: notCalled as never,
        publishImages: notCalled as never,
        unpinOrphans: notCalled as never,
        publishingLock: freePublishingLock,
      }),
    ).toBe(EXIT_USAGE)
    expect(errors[0]).toContain('usage: ipfs publish-lists')
  })

  it('runs unpin-orphans, dry run by default, and fails the exit code on a failure', async () => {
    const unpinOrphans = vi.fn(async () => ({
      dryRun: true,
      candidates: 1,
      unpinned: 0,
      failures: [{ target: 'cid-1', message: 'this key may not unpin' }],
    }))
    const { output } = collectingOutput()
    const code = await runIpfsCommand(['unpin-orphans'], {
      environment: {},
      output,
      publish: notCalled as never,
      publishImages: notCalled as never,
      unpinOrphans,
      publishingLock: freePublishingLock,
    })
    expect(code).toBe(EXIT_FAILED)
    expect(unpinOrphans).toHaveBeenCalledWith(expect.objectContaining({ dryRun: true }))
  })

  it('refuses an unknown flag on unpin-orphans and runs with --no-dry-run', async () => {
    const { output, errors } = collectingOutput()
    expect(
      await runIpfsCommand(['unpin-orphans', '--nope'], {
        environment: {},
        output,
        publish: notCalled as never,
        publishImages: notCalled as never,
        unpinOrphans: notCalled as never,
        publishingLock: freePublishingLock,
      }),
    ).toBe(EXIT_USAGE)
    expect(errors).toHaveLength(1)
    const unpinOrphans = vi.fn(async () => ({ dryRun: false, candidates: 0, unpinned: 0, failures: [] }))
    expect(
      await runIpfsCommand(['unpin-orphans', '--no-dry-run'], {
        environment: {},
        output,
        publish: notCalled as never,
        publishImages: notCalled as never,
        unpinOrphans,
        publishingLock: freePublishingLock,
      }),
    ).toBe(EXIT_OK)
    expect(unpinOrphans).toHaveBeenCalledWith(expect.objectContaining({ dryRun: false }))
  })
})

describe('runIpfsCommand publishing lock', () => {
  const summary = {
    dryRun: false,
    listsConsidered: 0,
    alreadyPublished: 0,
    newSnapshots: 0,
    unpinnedSnapshots: 0,
    failures: [],
  }

  it('refuses a real run while another run holds the lock, and never runs the publish', async () => {
    const { output, printed, errors } = collectingOutput()
    const publish = vi.fn(async () => summary as never)
    const code = await runIpfsCommand(['publish-lists', '--no-dry-run'], {
      environment: {},
      output,
      publish,
      publishImages: notCalled as never,
      unpinOrphans: notCalled as never,
      publishingLock: heldPublishingLock,
    })
    expect(code).toBe(EXIT_LOCKED)
    expect(EXIT_LOCKED).toBe(3)
    expect(errors).toEqual([LOCKED_MESSAGE])
    expect(printed).toEqual([JSON.stringify({ skipped: 'locked' })])
    expect(publish).not.toHaveBeenCalled()
  })

  it('does not take the lock for a dry run', async () => {
    const { output } = collectingOutput()
    const open = vi.fn(async () => ({ tryAcquire: async () => false, end: async () => undefined }))
    const publish = vi.fn(async () => summary as never)
    const code = await runIpfsCommand(['publish-lists'], {
      environment: {},
      output,
      publish,
      publishImages: notCalled as never,
      unpinOrphans: notCalled as never,
      publishingLock: { open },
    })
    expect(code).toBe(EXIT_OK)
    expect(open).not.toHaveBeenCalled()
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ dryRun: true }))
  })

  it('ends the lock session after a real run that succeeds', async () => {
    const { output } = collectingOutput()
    const end = vi.fn(async () => undefined)
    const code = await runIpfsCommand(['unpin-orphans', '--no-dry-run'], {
      environment: {},
      output,
      publish: notCalled as never,
      publishImages: notCalled as never,
      unpinOrphans: vi.fn(async () => ({ dryRun: false, candidates: 0, unpinned: 0, failures: [] }) as never),
      publishingLock: { open: async () => ({ tryAcquire: async () => true, end }) },
    })
    expect(code).toBe(EXIT_OK)
    expect(end).toHaveBeenCalledTimes(1)
  })
})
