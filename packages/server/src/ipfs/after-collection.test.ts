import { describe, expect, it, vi } from 'vitest'
import { publishAfterCollection, type AfterCollectionOptions } from './after-collection'
import { freePublishingLock, heldPublishingLock } from './__testing__/publishing-lock-fakes'

const listSummary = {
  dryRun: false,
  listsConsidered: 1,
  alreadyPublished: 0,
  newSnapshots: 1,
  unpinnedSnapshots: 0,
  failures: [],
}
const imageSummary = {
  dryRun: false,
  imagesConsidered: 2,
  alreadyPublished: 0,
  newImages: 2,
  failures: [],
  notice: { outcome: 'published', cid: 'c', sha256: 's', releasedPrevious: 0, failures: [] },
}

const build = (environment: Record<string, string | undefined>, overrides: Partial<AfterCollectionOptions> = {}) => {
  const logged: string[] = []
  const options: AfterCollectionOptions = {
    environment,
    log: (text) => logged.push(text),
    publishLists: vi.fn(async () => listSummary as never),
    publishImages: vi.fn(async () => imageSummary as never),
    publishingLock: freePublishingLock,
    ...overrides,
  }
  return { options, logged }
}

const WITH_TOKEN = { IPFS_PUBLISH_PINATA_TOKEN: 'token' }

describe('publishAfterCollection', () => {
  it('skips silently apart from one line when no token is configured', async () => {
    const { options, logged } = build({})
    await publishAfterCollection(options)
    expect(options.publishLists).not.toHaveBeenCalled()
    expect(options.publishImages).not.toHaveBeenCalled()
    expect(logged).toEqual(['ipfs publishing skipped: IPFS_PUBLISH_PINATA_TOKEN is not set'])
  })

  it('publishes the lists, then the images, and logs both summaries', async () => {
    const { options, logged } = build(WITH_TOKEN)
    await publishAfterCollection(options)
    expect(options.publishLists).toHaveBeenCalledWith(expect.objectContaining({ pinataToken: 'token' }))
    expect(options.publishImages).toHaveBeenCalledWith(expect.objectContaining({ pinataToken: 'token' }))
    expect(logged).toEqual([
      `ipfs publish-lists: ${JSON.stringify(listSummary)}`,
      `ipfs publish-images: ${JSON.stringify(imageSummary)}`,
    ])
  })

  it('keeps publishing the images when the lists fail, and never throws', async () => {
    const { options, logged } = build(WITH_TOKEN, {
      publishLists: vi.fn(async () => {
        throw new Error('database is down')
      }),
    })
    await expect(publishAfterCollection(options)).resolves.toEqual({ lists: 'failed', images: 0 })
    expect(options.publishImages).toHaveBeenCalled()
    expect(logged[0]).toBe('ipfs publish-lists failed, the collection pass is unaffected: database is down')
  })

  it('logs an image failure that is not an error object, and never throws', async () => {
    const { options, logged } = build(WITH_TOKEN, {
      publishImages: vi.fn(async () => {
        throw 'plain text'
      }),
    })
    await publishAfterCollection(options)
    expect(logged[1]).toBe('ipfs publish-images failed, the collection pass is unaffected: plain text')
  })

  it('skips with one line when the settings cannot be read, and publishes nothing', async () => {
    const environment: Record<string, string | undefined> = { IPFS_PUBLISH_PINATA_TOKEN: 'token' }
    Object.defineProperty(environment, 'IPFS_PUBLIC_BASE_URL', {
      get: () => {
        throw new Error('the environment is unreadable')
      },
    })
    const { options, logged } = build(environment)
    await publishAfterCollection(options)
    expect(options.publishLists).not.toHaveBeenCalled()
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatch(/^ipfs publishing skipped: /)
  })

  it('treats a non-error settings throw as text', async () => {
    const { options, logged } = build(WITH_TOKEN, {
      publishLists: vi.fn(async () => {
        throw 'plain'
      }),
      publishImages: vi.fn(async () => imageSummary as never),
    })
    await publishAfterCollection(options)
    expect(logged[0]).toMatch(/plain$/)
  })

  it('skips publishing with one line when another run holds the lock', async () => {
    const { options, logged } = build(WITH_TOKEN, { publishingLock: heldPublishingLock })
    await publishAfterCollection(options)
    expect(options.publishLists).not.toHaveBeenCalled()
    expect(options.publishImages).not.toHaveBeenCalled()
    expect(logged).toEqual(['ipfs publishing skipped: another IPFS publishing run is in progress'])
  })

  it('ends the lock session after the steps, even when they run', async () => {
    const end = vi.fn(async () => undefined)
    const { options } = build(WITH_TOKEN, {
      publishingLock: { open: async () => ({ tryAcquire: async () => true, end }) },
    })
    await publishAfterCollection(options)
    expect(end).toHaveBeenCalledTimes(1)
    expect(options.publishLists).toHaveBeenCalledTimes(1)
  })

  it('logs and returns when the lock cannot be taken, and never throws', async () => {
    const { options, logged } = build(WITH_TOKEN, {
      publishingLock: {
        open: async () => {
          throw new Error('database is down')
        },
      },
    })
    await expect(publishAfterCollection(options)).resolves.toEqual({ lists: 'failed', images: 'failed' })
    expect(options.publishLists).not.toHaveBeenCalled()
    expect(logged).toEqual(['ipfs publishing skipped, the collection pass is unaffected: database is down'])
  })

  it('reports each step as the count of failures it returned', async () => {
    const failure = { target: 'list-1', message: 'pin refused' }
    const { options } = build(WITH_TOKEN, {
      publishLists: vi.fn(async () => ({ ...listSummary, failures: [failure] }) as never),
      publishImages: vi.fn(async () => ({ ...imageSummary, failures: [failure, failure] }) as never),
    })
    await expect(publishAfterCollection(options)).resolves.toEqual({ lists: 1, images: 2 })
  })

  it('reports no outcome when no token is configured', async () => {
    const { options } = build({})
    await expect(publishAfterCollection(options)).resolves.toEqual({ lists: null, images: null })
  })

  it('reports no outcome when another run holds the lock', async () => {
    const { options } = build(WITH_TOKEN, { publishingLock: heldPublishingLock })
    await expect(publishAfterCollection(options)).resolves.toEqual({ lists: null, images: null })
  })

  it('reports both steps as failed when the settings cannot be read', async () => {
    const environment: Record<string, string | undefined> = { IPFS_PUBLISH_PINATA_TOKEN: 'token' }
    Object.defineProperty(environment, 'IPFS_PUBLIC_BASE_URL', {
      get: () => {
        throw new Error('the environment is unreadable')
      },
    })
    const { options } = build(environment)
    await expect(publishAfterCollection(options)).resolves.toEqual({ lists: 'failed', images: 'failed' })
  })
})
