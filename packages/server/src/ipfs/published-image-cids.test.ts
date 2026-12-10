import { describe, expect, it, vi } from 'vitest'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { lookupPublishedImageCids } from './published-image-cids'

const SHA_A = 'a'.repeat(64)
const SHA_B = 'b'.repeat(64)

/** A select chain that answers with the rows it is given. */
const fakeDatabase = (rows: { sha256: string; cid: string }[]) => {
  const orderBy = vi.fn(async () => rows)
  const where = vi.fn(() => ({ orderBy }))
  const from = vi.fn(() => ({ where }))
  const select = vi.fn(() => ({ from }))
  return { database: { select } as never, select, where }
}

vi.mock('../db/drizzle', () => ({
  getDrizzle: () => fakeDatabase([{ sha256: SHA_B, cid: 'cid-from-default' }]).database,
}))

describe('lookupPublishedImageCids', () => {
  it('answers an empty map without a query when no digest is asked for', async () => {
    const { database, select } = fakeDatabase([])
    expect(await lookupPublishedImageCids([], { database })).toEqual(new Map())
    expect(select).not.toHaveBeenCalled()
  })

  it('maps each digest to its CID, keeping the first CID in CID order', async () => {
    const { database, where } = fakeDatabase([
      { sha256: SHA_A, cid: 'cid-1' },
      { sha256: SHA_A, cid: 'cid-2' },
    ])
    const cids = await lookupPublishedImageCids([SHA_A], { database })
    expect(cids.get(SHA_A)).toBe('cid-1')
    expect(cids.size).toBe(1)
    expect(where).toHaveBeenCalledTimes(1)
  })

  it('sends any number of digests as one array parameter', async () => {
    const { database, where } = fakeDatabase([])
    const digests = Array.from({ length: 70_000 }, (_, index) => index.toString(16).padStart(64, '0'))
    await lookupPublishedImageCids(digests, { database })
    const condition = (where.mock.calls[0] as unknown as [SQL])[0]
    const query = new PgDialect().sqlToQuery(condition)
    expect(query.sql).toContain('= any($2::text[])')
    expect(query.params).toEqual(['image', digests])
  })

  it('uses the process database when none is given', async () => {
    expect((await lookupPublishedImageCids([SHA_B])).get(SHA_B)).toBe('cid-from-default')
  })
})
