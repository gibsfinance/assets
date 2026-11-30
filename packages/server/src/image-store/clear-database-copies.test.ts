import { beforeEach, describe, expect, it, vi } from 'vitest'
import config from '../../config'
import { createDrizzleHarness, renderSql, sqlParams } from '../db/__testing__/drizzle-harness'
import { createMemoryBlobStore, type MemoryBlobStore } from './__testing__/memory-store'
import { EXAMPLE_LIMIT } from './backfill'
import { clearDatabaseCopies } from './clear-database-copies'
import { hashBytes } from './hash'

const harness = createDrizzleHarness()
/** The harness stands in for the Drizzle handle; its chain types are looser than the real ones. */
const fakeDatabase = harness.db as never
const state = vi.hoisted(() => ({ store: undefined as unknown }))
vi.mock('../logger', () => ({ log: vi.fn() }))
vi.mock('../db/drizzle', () => ({ getDrizzle: () => harness.db }))
vi.mock('./index', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./index')>()),
  getImageStore: () => state.store,
}))

const first = Buffer.from('first picture')
const second = Buffer.from('second picture')
const allowed = () => false
const refused = () => true

/** A row as the batch query returns it, for bytes already in the store. */
const rowFor = (imageHash: string, bytes: Buffer, overrides: Record<string, unknown> = {}) => ({
  imageHash,
  contentSha256: hashBytes(bytes),
  byteSize: bytes.length,
  octetLength: bytes.length,
  ...overrides,
})

/** The step of a recorded query with this method name. */
const stepOf = (query: (typeof harness.queries)[number], method: string) =>
  query.steps.find((step) => step.method === method)

const renderedWhere = (query: (typeof harness.queries)[number]) => renderSql(stepOf(query, 'where')?.args[0])

/** Queues the count of rows with a database copy and no digest. */
const queueNotExported = (total: number) => harness.queueResult({ rows: [{ total }] })

/** The recorded queries that changed a row, and the ones that only read. */
const updatesOf = () => harness.queries.filter((query) => query.root === 'update')
const selectsOf = () => harness.queries.filter((query) => query.root === 'select')
/** Reads made after the batch read, which check the database copy against its digest. */
const guardReadsOf = () => selectsOf().filter((query) => renderedWhere(query).includes('encode(sha256('))

let store: MemoryBlobStore

beforeEach(() => {
  harness.reset()
  store = createMemoryBlobStore()
  state.store = store
  config.imageBytesInDatabase = false
})

describe('clearDatabaseCopies: refusal', () => {
  it('refuses to run while IMAGE_BYTES_IN_DATABASE is true, and touches nothing', async () => {
    await expect(
      clearDatabaseCopies({ database: fakeDatabase, store, dryRun: false, readImageBytesInDatabase: refused }),
    ).rejects.toThrow(/IMAGE_BYTES_IN_DATABASE is true/)

    expect(harness.queries).toEqual([])
  })

  it('reads the process setting when none is injected', async () => {
    config.imageBytesInDatabase = true

    await expect(clearDatabaseCopies({ database: fakeDatabase, store })).rejects.toThrow(/Refusing to clear/)
    expect(harness.queries).toEqual([])
  })
})

describe('clearDatabaseCopies: dry run', () => {
  it('is the default, and reads and checks every row but changes nothing', async () => {
    await store.put(first)
    await store.put(second)
    queueNotExported(0)
    harness.queueResult([rowFor('hash-a', first), rowFor('hash-b', second)])
    harness.queueResult([{ imageHash: 'hash-a' }]) // guard matches hash-a
    harness.queueResult([{ imageHash: 'hash-b' }]) // guard matches hash-b
    harness.queueResult([])

    const summary = await clearDatabaseCopies({ database: fakeDatabase, store, readImageBytesInDatabase: allowed })

    expect(summary).toEqual({
      dryRun: true,
      examined: 2,
      cleared: 0,
      bytesCleared: 0,
      wouldClear: 2,
      bytesWouldClear: first.length + second.length,
      skipped: 0,
      missingFiles: 0,
      wrongFiles: 0,
      notExported: 0,
      examples: { missingFiles: [], wrongFiles: [] },
      ok: true,
    })
    expect(updatesOf()).toEqual([])
    expect(selectsOf().length).toBeGreaterThan(0)
  })

  it('counts a row whose database copy no longer matches its digest as skipped, not as would clear', async () => {
    await store.put(first)
    queueNotExported(0)
    harness.queueResult([rowFor('hash-a', first)])
    harness.queueResult([]) // guard finds no match
    harness.queueResult([])

    const summary = await clearDatabaseCopies({
      database: fakeDatabase,
      store,
      dryRun: true,
      readImageBytesInDatabase: allowed,
    })

    expect(summary).toMatchObject({ wouldClear: 0, skipped: 1, examined: 1 })
  })
})

describe('clearDatabaseCopies: real run', () => {
  it('empties each verified database copy with a guarded update, and totals the bytes', async () => {
    await store.put(first)
    queueNotExported(3)
    harness.queueResult([rowFor('hash-a', first)])
    harness.queueResult([{ imageHash: 'hash-a' }]) // the update matched
    harness.queueResult([])

    const summary = await clearDatabaseCopies({
      database: fakeDatabase,
      store,
      dryRun: false,
      readImageBytesInDatabase: allowed,
    })

    expect(summary).toMatchObject({
      dryRun: false,
      examined: 1,
      cleared: 1,
      bytesCleared: first.length,
      notExported: 3,
      ok: true,
    })
    expect(summary.wouldClear).toBe(0)
    const [update] = updatesOf()
    expect(stepOf(update, 'set')?.args[0]).toEqual({ content: null })
    const where = renderedWhere(update)
    expect(where).toContain('"image"."image_hash" = $')
    expect(where).toContain('"image"."content_sha256" = $')
    expect(where).toContain('encode(sha256("image"."content"), \'hex\') = $')
    expect(sqlParams(stepOf(update, 'where')?.args[0])).toEqual(
      expect.arrayContaining(['hash-a', hashBytes(first), hashBytes(first)]),
    )
  })

  it('does not write the digest or the length: it sets only content', async () => {
    await store.put(first)
    queueNotExported(0)
    harness.queueResult([rowFor('hash-a', first)])
    harness.queueResult([{ imageHash: 'hash-a' }])
    harness.queueResult([])

    await clearDatabaseCopies({ database: fakeDatabase, store, dryRun: false, readImageBytesInDatabase: allowed })

    const [update] = updatesOf()
    expect(Object.keys(stepOf(update, 'set')?.args[0] as object)).toEqual(['content'])
  })

  it('counts a row whose guarded update matches nothing as skipped, and leaves it', async () => {
    await store.put(first)
    queueNotExported(0)
    harness.queueResult([rowFor('hash-a', first)])
    harness.queueResult([]) // changed between the read and the update
    harness.queueResult([])

    const summary = await clearDatabaseCopies({
      database: fakeDatabase,
      store,
      dryRun: false,
      readImageBytesInDatabase: allowed,
    })

    expect(summary).toMatchObject({ cleared: 0, bytesCleared: 0, skipped: 1, ok: true })
  })
})

describe('clearDatabaseCopies: file problems', () => {
  it('reports a row whose file is not in the store, and leaves it alone', async () => {
    queueNotExported(0)
    harness.queueResult([rowFor('hash-gone', first)])
    harness.queueResult([])

    const summary = await clearDatabaseCopies({
      database: fakeDatabase,
      store,
      dryRun: false,
      readImageBytesInDatabase: allowed,
    })

    expect(summary).toMatchObject({ missingFiles: 1, wrongFiles: 0, cleared: 0, ok: false })
    expect(summary.examples).toEqual({ missingFiles: ['hash-gone'], wrongFiles: [] })
    expect(updatesOf()).toEqual([])
    expect(guardReadsOf()).toEqual([])
  })

  it('reports a file that is the wrong length, and a file of the right length that hashes to something else', async () => {
    await store.put(first)
    // Stored under the digest of second, but holding other bytes of the same length.
    store.blobs.set(hashBytes(second), { bytes: Buffer.alloc(second.length, 'x'), modifiedAtMs: 0 })
    queueNotExported(0)
    harness.queueResult([rowFor('hash-short', first, { byteSize: first.length + 1 }), rowFor('hash-other', second)])
    harness.queueResult([])

    const summary = await clearDatabaseCopies({
      database: fakeDatabase,
      store,
      dryRun: false,
      readImageBytesInDatabase: allowed,
    })

    expect(summary).toMatchObject({ wrongFiles: 2, missingFiles: 0, cleared: 0, ok: false })
    expect(summary.examples.wrongFiles).toEqual(['hash-short', 'hash-other'])
  })

  it('treats a row with no recorded length as wrong, because no file can match it', async () => {
    await store.put(first)
    queueNotExported(0)
    harness.queueResult([rowFor('hash-a', first, { byteSize: null })])
    harness.queueResult([])

    const summary = await clearDatabaseCopies({
      database: fakeDatabase,
      store,
      dryRun: false,
      readImageBytesInDatabase: allowed,
    })

    expect(summary).toMatchObject({ wrongFiles: 1, cleared: 0 })
  })

  it('lists no more than the example limit of each kind of problem, but counts them all', async () => {
    const rows = Array.from({ length: EXAMPLE_LIMIT + 2 }, (_, index) => rowFor(`hash-${index}`, first))
    queueNotExported(0)
    harness.queueResult(rows)
    harness.queueResult([])

    const summary = await clearDatabaseCopies({
      database: fakeDatabase,
      store,
      dryRun: false,
      readImageBytesInDatabase: allowed,
    })

    expect(summary.missingFiles).toBe(EXAMPLE_LIMIT + 2)
    expect(summary.examples.missingFiles).toHaveLength(EXAMPLE_LIMIT)
    expect(summary.examples.missingFiles[0]).toBe('hash-0')
  })
})

describe('clearDatabaseCopies: batches', () => {
  it('resumes after the last row of each batch, and pauses between batches when asked', async () => {
    await store.put(first)
    await store.put(second)
    const sleep = vi.fn(async () => undefined)
    queueNotExported(0)
    harness.queueResult([rowFor('hash-a', first)])
    harness.queueResult([{ imageHash: 'hash-a' }])
    harness.queueResult([rowFor('hash-b', second)])
    harness.queueResult([{ imageHash: 'hash-b' }])
    harness.queueResult([])

    const summary = await clearDatabaseCopies({
      database: fakeDatabase,
      store,
      dryRun: false,
      batchSize: 1,
      sleepMs: 25,
      sleep,
      readImageBytesInDatabase: allowed,
    })

    expect(summary).toMatchObject({ examined: 2, cleared: 2 })
    const reads = selectsOf()
    expect(stepOf(reads[0], 'limit')?.args).toEqual([1])
    expect(renderedWhere(reads[1])).toContain('"image"."image_hash" > $')
    expect(sqlParams(stepOf(reads[1], 'where')?.args[0])).toContain('hash-a')
    expect(sleep).toHaveBeenCalledTimes(2)
    expect(sleep).toHaveBeenCalledWith(25)
  })

  it('does not pause by default, and uses a timer when a pause is asked for without a clock', async () => {
    queueNotExported(0)
    harness.queueResult([])
    await clearDatabaseCopies({ database: fakeDatabase, store, readImageBytesInDatabase: allowed })

    harness.reset()
    await store.put(first)
    queueNotExported(0)
    harness.queueResult([rowFor('hash-a', first)])
    harness.queueResult([{ imageHash: 'hash-a' }])
    harness.queueResult([])
    const summary = await clearDatabaseCopies({
      database: fakeDatabase,
      store,
      dryRun: false,
      batchSize: 1,
      sleepMs: 1,
      readImageBytesInDatabase: allowed,
    })
    expect(summary.cleared).toBe(1)
  })

  it('uses the process database and store, and the dry run, when none are passed', async () => {
    queueNotExported(4)
    harness.queueResult([])

    const summary = await clearDatabaseCopies({ readImageBytesInDatabase: allowed })

    expect(summary).toMatchObject({ dryRun: true, examined: 0, notExported: 4, ok: true })
  })

  it('reads the process setting by default, which refuses when it is true', async () => {
    config.imageBytesInDatabase = true
    await expect(clearDatabaseCopies({ database: fakeDatabase, store })).rejects.toThrow(/Refusing/)
  })
})
