import { describe, expect, it, vi } from 'vitest'
import { publishAfterCollection, type AfterCollectionOptions } from './after-collection'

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
    await expect(publishAfterCollection(options)).resolves.toBeUndefined()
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
})
