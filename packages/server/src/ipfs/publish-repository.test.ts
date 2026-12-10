import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDrizzleHarness, renderSql, sqlParams } from '../db/__testing__/drizzle-harness'
import { createPublishRepository } from './publish-repository'

const harness = createDrizzleHarness()
// The publisher imports the snapshot builder, which loads the terminal renderer. The builder has its own tests.
vi.mock('../server/list/ipfs-snapshot', () => ({ buildIpfsListSnapshot: () => Buffer.alloc(0) }))
vi.mock('../db/drizzle', () => ({ getDrizzle: () => harness.db }))

// The database module opens a connection pool and the terminal renderer when it loads, so the
// two reads the repository makes through it are stood in for here.
const served = vi.hoisted(() => ({ rows: [] as unknown[], tokens: [] as unknown[] }))
vi.mock('../db', () => ({
  getLists: vi.fn(async () => served.rows),
  getTokensUnderListId: () => ({
    where: () => ({ orderBy: async () => served.tokens }),
  }),
}))

const repository = createPublishRepository({ database: harness.db as never })

beforeEach(() => {
  harness.reset()
  served.rows = []
  served.tokens = []
})

describe('createPublishRepository reads', () => {
  it('lists the lists that have a published version', async () => {
    harness.queueResult([{ providerKey: 'example', listKey: 'main' }])
    expect(await repository.listPublishableLists()).toEqual([{ providerKey: 'example', listKey: 'main' }])
    expect(harness.queries[0].root).toBe('selectDistinct')
  })

  it('serves no current list when none is served', async () => {
    expect(await repository.currentList('example', 'missing')).toBeNull()
  })

  it('returns the served version with its creation time', async () => {
    served.rows = [
      {
        listId: 'list-a',
        name: 'Example',
        imageHash: null,
        ext: null,
        mode: null,
        uri: null,
        major: 1,
        minor: 2,
        patch: 3,
      },
    ]
    harness.queueResult([{ createdAt: '2026-11-01T10:00:00.000Z' }])
    expect(await repository.currentList('example', 'main')).toEqual({
      listId: 'list-a',
      name: 'Example',
      imageHash: null,
      ext: null,
      mode: null,
      uri: null,
      createdAt: '2026-11-01T10:00:00.000Z',
      major: 1,
      minor: 2,
      patch: 3,
    })
  })

  it('returns the tokens of a list version', async () => {
    served.tokens = [{ tokenId: 't1' }]
    expect(await repository.listTokens('list-a')).toEqual([{ tokenId: 't1' }])
  })

  it('reads snapshot rows with their times in milliseconds, pinned or not', async () => {
    const when = new Date('2026-11-01T10:00:00.000Z')
    harness.queueResult([
      { listId: 'list-a', sha256: 'a'.repeat(64), cid: 'cid-1', publishedAt: when, unpinnedAt: null },
      { listId: 'list-a', sha256: 'b'.repeat(64), cid: 'cid-2', publishedAt: when, unpinnedAt: when },
    ])
    expect(await repository.snapshotsOfList('list-a')).toEqual([
      { listId: 'list-a', sha256: 'a'.repeat(64), cid: 'cid-1', publishedAtMs: when.getTime(), unpinnedAtMs: null },
      {
        listId: 'list-a',
        sha256: 'b'.repeat(64),
        cid: 'cid-2',
        publishedAtMs: when.getTime(),
        unpinnedAtMs: when.getTime(),
      },
    ])
    harness.queueResult([])
    expect(await repository.allSnapshots()).toEqual([])
  })

  it('finds the bytes behind a CID, or nothing', async () => {
    harness.queueResult([{ sha256: 'a'.repeat(64), kind: 'list-snapshot' }])
    expect(await repository.findPublishedObject('cid-1')).toEqual({ sha256: 'a'.repeat(64), kind: 'list-snapshot' })
    harness.queueResult([])
    expect(await repository.findPublishedObject('cid-missing')).toBeNull()
    const lookup = harness.queries.filter((query) => query.root === 'select').at(-1)!
    expect(sqlParams(lookup.steps.find((step) => step.method === 'where')!.args[0])).toContain('cid-missing')
  })
})

describe('createPublishRepository writes', () => {
  it('records a snapshot in the CID table once, and in the list table with a conflict update', async () => {
    harness.queueResult([])
    harness.queueResult([])
    await repository.recordSnapshot({
      listId: 'list-a',
      sha256: 'a'.repeat(64),
      cid: 'cid-1',
      byteSize: 12,
      publishedAtMs: 1_000,
    })
    const inserts = harness.queries.filter((query) => query.root === 'insert')
    expect(inserts).toHaveLength(2)
    expect(inserts[0].steps.map((step) => step.method)).toEqual(['insert', 'values', 'onConflictDoNothing'])
    const conflict = inserts[1].steps.find((step) => step.method === 'onConflictDoUpdate')!.args[0] as {
      set: Record<string, unknown>
    }
    expect(Object.keys(conflict.set).sort()).toEqual(['cid', 'publishedAt', 'unpinnedAt'])
    expect(conflict.set.unpinnedAt).toBeNull()
  })

  it('marks one snapshot as unpinned at a given time', async () => {
    harness.queueResult([])
    await repository.markUnpinned({ listId: 'list-a', sha256: 'a'.repeat(64), unpinnedAtMs: 5_000 })
    const update = harness.queries.find((query) => query.root === 'update')!
    const set = update.steps.find((step) => step.method === 'set')!.args[0] as { unpinnedAt: Date }
    expect(set.unpinnedAt.getTime()).toBe(5_000)
    expect(renderSql(update.steps.find((step) => step.method === 'where')!.args[0])).toContain('"list_ipfs_snapshot"')
  })
})

describe('createPublishRepository defaults', () => {
  it('uses the process database when none is given', async () => {
    const defaulted = createPublishRepository()
    harness.queueResult([{ providerKey: 'example', listKey: 'main' }])
    expect(await defaulted.listPublishableLists()).toEqual([{ providerKey: 'example', listKey: 'main' }])
  })
})

describe('createPublishRepository object and notice methods', () => {
  it('lists the rows of one kind', async () => {
    harness.queueResult([{ cid: 'cid-1', sha256: 'a'.repeat(64), kind: 'image', contentType: 'image/png' }])
    expect(await repository.listPublishedObjects('image')).toEqual([
      { cid: 'cid-1', sha256: 'a'.repeat(64), kind: 'image', contentType: 'image/png' },
    ])
    expect(harness.queries[0].root).toBe('select')
  })

  it('answers the pinned notice, or null when none is pinned', async () => {
    harness.queueResult([
      { cid: 'cid-n', sha256: 'n'.repeat(64), kind: 'notice', contentType: 'text/plain; charset=utf-8' },
    ])
    expect(await repository.currentNotice()).toMatchObject({ cid: 'cid-n' })
    harness.queueResult([])
    expect(await repository.currentNotice()).toBeNull()
  })

  it('records an object and forgets one', async () => {
    harness.queueResult([])
    harness.queueResult([])
    await repository.recordPublishedObject({
      cid: 'cid-1',
      sha256: 'a'.repeat(64),
      kind: 'image',
      byteSize: 3,
      contentType: 'image/png',
      publishedAtMs: 1,
    })
    expect(harness.queries[0].root).toBe('insert')
    await repository.deletePublishedObject('cid-1')
    expect(harness.queries[1].root).toBe('delete')
  })

  it('reads the attribution of each digest once, from the first list row, and leaves a digest with no row out', async () => {
    expect(await repository.listImageAttribution([])).toEqual([])
    harness.queueResult([
      {
        sha256: 'a'.repeat(64),
        uri: 'https://x/a.png',
        providerKey: 'p',
        entryLicense: 'MIT',
        listLicense: null,
        listLicenseUrl: null,
        listAttribution: null,
      },
      {
        sha256: 'a'.repeat(64),
        uri: 'https://x/a.png',
        providerKey: 'q',
        entryLicense: null,
        listLicense: null,
        listLicenseUrl: null,
        listAttribution: null,
      },
      {
        sha256: null,
        uri: 'https://x/none',
        providerKey: null,
        entryLicense: null,
        listLicense: null,
        listLicenseUrl: null,
        listAttribution: null,
      },
    ])
    expect(await repository.listImageAttribution(['a'.repeat(64)])).toEqual([
      {
        providerKey: 'p',
        uri: 'https://x/a.png',
        entryLicense: 'MIT',
        listLicense: null,
        listLicenseUrl: null,
        listAttribution: null,
      },
    ])
    const condition = harness.queries[0].steps.find((step) => step.method === 'where')!.args[0]
    expect(renderSql(condition)).toContain('= any(')
    expect(sqlParams(condition)).toEqual([['a'.repeat(64)]])
  })

  it('finds published images that no stored image names', async () => {
    harness.queueResult([{ cid: 'cid-orphan', sha256: 'a'.repeat(64) }])
    expect(await repository.orphanedImageObjects()).toEqual([{ cid: 'cid-orphan', sha256: 'a'.repeat(64) }])
    const notExists = harness.queries[0].steps.find((step) => step.method === 'where')!.args[0]
    expect(renderSql(notExists)).toContain('"image"."content_sha256"')
  })
})
