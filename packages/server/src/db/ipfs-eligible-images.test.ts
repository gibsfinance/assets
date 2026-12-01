import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDrizzleHarness, renderSql, sqlParams } from './__testing__/drizzle-harness'

const harness = createDrizzleHarness()
vi.mock('./drizzle', () => ({ getDrizzle: () => harness.db }))

import { listIpfsEligibleImages } from './ipfs-eligible-images'

const SHA_A = 'a'.repeat(64)
const SHA_B = 'b'.repeat(64)

beforeEach(() => {
  harness.reset()
})

describe('listIpfsEligibleImages', () => {
  it('reads distinct stored rasters with a digest, a length and a publishable extension, in sha256 order', async () => {
    harness.queueResult([])

    await listIpfsEligibleImages({ after: null, pageSize: 10 })

    const [query] = harness.queries
    expect(query.root).toBe('selectDistinctOn')
    expect(query.steps.map((step) => step.method)).toEqual(['selectDistinctOn', 'from', 'where', 'orderBy', 'limit'])
    const where = renderSql(query.steps[2].args[0])
    expect(where).toContain('"content_sha256" is not null')
    expect(where).toContain('"byte_size" > ')
    expect(where).toContain('"ext" in (')
    expect(where).not.toContain('"content_sha256" > ')
    expect(sqlParams(query.steps[2].args[0])).toEqual(expect.arrayContaining(['.png', '.jpg', '.avif', 0]))
    expect(sqlParams(query.steps[2].args[0])).not.toContain('.svg')
    expect(renderSql(query.steps[3].args[0])).toContain('"content_sha256" asc')
    expect(query.steps[4].args).toEqual([10])
  })

  it('starts strictly after the cursor when one is given', async () => {
    harness.queueResult([])

    await listIpfsEligibleImages({ after: SHA_A, pageSize: 5 })

    const where = harness.queries[0].steps[2].args[0]
    expect(renderSql(where)).toContain('"content_sha256" > ')
    expect(sqlParams(where)).toContain(SHA_A)
  })

  it('maps each row to its file and the media type its extension is served as', async () => {
    harness.queueResult([
      { sha256: SHA_A, byteSize: '1234', ext: '.jpeg' },
      { sha256: SHA_B, byteSize: 99, ext: '.png' },
    ])

    const page = await listIpfsEligibleImages({ after: null, pageSize: 5 })

    expect(page).toEqual({
      images: [
        { sha256: SHA_A, byteSize: 1234, ext: '.jpeg', contentType: 'image/jpeg' },
        { sha256: SHA_B, byteSize: 99, ext: '.png', contentType: 'image/png' },
      ],
      nextCursor: null,
    })
  })

  it('returns the last sha256 as the cursor when the page is full, so the next page follows it', async () => {
    harness.queueResult([
      { sha256: SHA_A, byteSize: 1, ext: '.png' },
      { sha256: SHA_B, byteSize: 2, ext: '.gif' },
    ])

    const page = await listIpfsEligibleImages({ after: null, pageSize: 2 })

    expect(page.nextCursor).toBe(SHA_B)
  })

  it('returns no cursor and no images when nothing is eligible', async () => {
    harness.queueResult([])

    expect(await listIpfsEligibleImages({ after: SHA_B, pageSize: 3 })).toEqual({ images: [], nextCursor: null })
  })

  it.each([0, -1, 1.5, Number.NaN])('refuses a page size of %s before it touches the database', async (pageSize) => {
    await expect(listIpfsEligibleImages({ after: null, pageSize })).rejects.toThrow(RangeError)
    expect(harness.queries).toHaveLength(0)
  })
})
