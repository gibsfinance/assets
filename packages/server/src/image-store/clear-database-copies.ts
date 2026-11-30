/**
 * @module image-store/clear-database-copies
 * Empties the duplicate copy of image bytes that older rows keep in `image.content`.
 *
 * A row written before the image store kept its bytes in `content`. After `images export` has
 * copied them into the store, the row names its file by digest and length, and every reader
 * takes the bytes from the store. The copy in `content` is then never read. This module sets
 * that copy to NULL, so Postgres can reuse the space once `VACUUM` runs.
 *
 * The digest and the length stay on the row. Setting `content` to NULL does not fire the
 * trigger `image_clear_stale_digest` (migration 0022), because that trigger acts only when the
 * new `content` is not NULL. A test against the real database checks that the digest and the
 * length survive.
 *
 * Every row is checked before it is touched. Its file must exist in the store, hash to its
 * digest, and have its recorded length. The update is then guarded: it runs only while the
 * database copy still hashes to the digest. A row that fails either check is left alone and
 * reported.
 *
 * Nothing here drops a column or runs `VACUUM`. The operator runs `VACUUM image` by hand after
 * this command, without `FULL`.
 */
import { and, asc, eq, gt, isNotNull, sql as dsql } from 'drizzle-orm'
import config from '../../config'
import { getDrizzle } from '../db/drizzle'
import * as s from '../db/schema'
import { log } from '../logger'
import { DEFAULT_BATCH_SIZE, EXAMPLE_LIMIT, type BackfillDependencies } from './backfill'
import { getImageStore, hashBytes, type BlobStore } from './index'

/** Options for {@link clearDatabaseCopies}. */
export type ClearDatabaseCopiesOptions = BackfillDependencies & {
  /** Rows per batch. Defaults to {@link DEFAULT_BATCH_SIZE}. */
  batchSize?: number
  /** Pause between batches, in milliseconds, to leave the database room for its other work. Defaults to 0. */
  sleepMs?: number
  /** When true (the default), read and check everything and change nothing. */
  dryRun?: boolean
  /**
   * Reads the setting `IMAGE_BYTES_IN_DATABASE`. Defaults to the process's configuration.
   * Tests pass a fake.
   */
  readImageBytesInDatabase?: () => boolean
}

/** What {@link clearDatabaseCopies} did. Each list holds at most {@link EXAMPLE_LIMIT} image hashes. */
export type ClearDatabaseCopiesSummary = {
  /** True when nothing was changed. */
  dryRun: boolean
  /** Rows read: those with a database copy and a digest. */
  examined: number
  /** Rows whose database copy was set to NULL. Always 0 in a dry run. */
  cleared: number
  /** Total length of the database copies that were set to NULL. Always 0 in a dry run. */
  bytesCleared: number
  /** Rows a real run would clear. Counted only in a dry run. */
  wouldClear: number
  /** Total length of the database copies a real run would clear. Counted only in a dry run. */
  bytesWouldClear: number
  /** Rows left alone because the database copy changed, or no longer hashes to the digest, when checked. */
  skipped: number
  /** Rows whose file is not in the store. Left alone. */
  missingFiles: number
  /** Rows whose file is in the store but does not hash to the digest, or is not the recorded length. Left alone. */
  wrongFiles: number
  /**
   * Rows that hold bytes in the database and have no digest. Left alone: run `images export` first.
   * Link-only rows hold an empty value there, not bytes, so they are not counted.
   */
  notExported: number
  /** Example `image_hash` values for each kind of file problem. */
  examples: { missingFiles: string[]; wrongFiles: string[] }
  /** True when no file is missing or wrong. */
  ok: boolean
}

/** A row read in a batch, with what the check and the update need. */
type CandidateRow = {
  imageHash: string
  contentSha256: string
  byteSize: number | null
  /** Length of the database copy, read in SQL so the bytes never enter memory. */
  octetLength: number
}

/** The result of checking one row's file. */
type FileCheck = 'ok' | 'missing' | 'wrong'

/** What happened to one row. `skipped` covers a database copy that changed or no longer matches its digest. */
type RowOutcome = {
  kind: 'cleared' | 'wouldClear' | 'skipped' | 'missingFile' | 'wrongFile'
  imageHash: string
  octetLength: number
}

/** The count each outcome adds one to. */
const COUNT_KEY = {
  cleared: 'cleared',
  wouldClear: 'wouldClear',
  skipped: 'skipped',
  missingFile: 'missingFiles',
  wrongFile: 'wrongFiles',
} as const satisfies Record<RowOutcome['kind'], keyof ClearDatabaseCopiesSummary>

/**
 * Sets the database copy of every row whose bytes are safely in the image store to NULL.
 *
 * Rows are taken in `image_hash` order, a batch at a time, from the first row after the last
 * one read. For each row the file is read from the store and checked against the digest and the
 * length on the row. A row that passes is cleared with a guarded update, which runs only while
 * `content` still hashes to the digest. A dry run runs the same guard as a read, and changes
 * nothing.
 *
 * The command refuses to run when `IMAGE_BYTES_IN_DATABASE` is true. In that case the server and
 * the collector keep writing database copies, so clearing them would be undone.
 *
 * @param options See {@link ClearDatabaseCopiesOptions}.
 * @returns Counts of what was done and what was left alone.
 * @throws Error when `IMAGE_BYTES_IN_DATABASE` is true.
 */
export async function clearDatabaseCopies(
  options: ClearDatabaseCopiesOptions = {},
): Promise<ClearDatabaseCopiesSummary> {
  const {
    database = getDrizzle(),
    store = getImageStore(),
    sleep = defaultSleep,
    batchSize = DEFAULT_BATCH_SIZE,
    sleepMs = 0,
    dryRun = true,
    readImageBytesInDatabase = () => config.imageBytesInDatabase,
  } = options
  if (readImageBytesInDatabase()) {
    throw new Error(
      'Refusing to clear database copies: IMAGE_BYTES_IN_DATABASE is true, so the server and the collector ' +
        'would write them again. Set it to false in this environment, restart both, and run this again.',
    )
  }
  const summary: ClearDatabaseCopiesSummary = {
    dryRun,
    examined: 0,
    cleared: 0,
    bytesCleared: 0,
    wouldClear: 0,
    bytesWouldClear: 0,
    skipped: 0,
    missingFiles: 0,
    wrongFiles: 0,
    notExported: await countNotExported(database),
    examples: { missingFiles: [], wrongFiles: [] },
    ok: false,
  }
  let cursor = ''
  for (;;) {
    const rows = await database
      .select({
        imageHash: s.image.imageHash,
        contentSha256: s.image.contentSha256,
        byteSize: s.image.byteSize,
        octetLength: dsql<number>`octet_length(${s.image.content})`,
      })
      .from(s.image)
      .where(and(isNotNull(s.image.content), isNotNull(s.image.contentSha256), gt(s.image.imageHash, cursor)))
      .orderBy(asc(s.image.imageHash))
      .limit(batchSize)
    if (rows.length === 0) break
    for (const row of rows) {
      summary.examined += 1
      // The query selects only rows with a digest, so this is never null.
      const candidate = { ...row, contentSha256: row.contentSha256 as string }
      recordOutcome(summary, await clearRow(candidate, { database, store, dryRun }))
    }
    cursor = rows[rows.length - 1].imageHash
    log(
      'images clear-database-copies: %d examined, %d cleared, %d would clear, %d skipped, %d missing or wrong',
      summary.examined,
      summary.cleared,
      summary.wouldClear,
      summary.skipped,
      summary.missingFiles + summary.wrongFiles,
    )
    if (sleepMs > 0) await sleep(sleepMs)
  }
  summary.ok = summary.missingFiles === 0 && summary.wrongFiles === 0
  return summary
}

/** Waits. The default is a timer. */
const defaultSleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds))

/** Counts rows that have a database copy and no digest. Those need `images export` first. */
async function countNotExported(database: NonNullable<BackfillDependencies['database']>): Promise<number> {
  const [result] = (
    await database.execute<{ total: number }>(
      dsql`SELECT count(*)::int AS total FROM ${s.image}
        WHERE octet_length(${s.image.content}) > 0 AND ${s.image.contentSha256} IS NULL`,
    )
  ).rows
  return result.total
}

/** Adds one row's outcome to the summary. Mutates the summary, which the caller owns. */
function recordOutcome(summary: ClearDatabaseCopiesSummary, outcome: RowOutcome): void {
  summary[COUNT_KEY[outcome.kind]] += 1
  if (outcome.kind === 'cleared') summary.bytesCleared += outcome.octetLength
  if (outcome.kind === 'wouldClear') summary.bytesWouldClear += outcome.octetLength
  if (outcome.kind === 'missingFile') keepExample(summary.examples.missingFiles, outcome.imageHash)
  if (outcome.kind === 'wrongFile') keepExample(summary.examples.wrongFiles, outcome.imageHash)
}

/** Appends an example while the list has room. */
function keepExample(examples: string[], imageHash: string): void {
  if (examples.length < EXAMPLE_LIMIT) examples.push(imageHash)
}

/**
 * Checks one row's file, then clears its database copy, or in a dry run only checks that the
 * guarded update would match.
 */
async function clearRow(
  row: CandidateRow,
  {
    database,
    store,
    dryRun,
  }: { database: NonNullable<BackfillDependencies['database']>; store: BlobStore; dryRun: boolean },
): Promise<RowOutcome> {
  const location = { imageHash: row.imageHash, octetLength: row.octetLength }
  const fileCheck = await checkFile(row, store)
  if (fileCheck === 'missing') return { ...location, kind: 'missingFile' }
  if (fileCheck === 'wrong') return { ...location, kind: 'wrongFile' }
  const matched = dryRun
    ? await database.select({ imageHash: s.image.imageHash }).from(s.image).where(databaseCopyMatches(row))
    : await database
        .update(s.image)
        .set({ content: null })
        .where(databaseCopyMatches(row))
        .returning({ imageHash: s.image.imageHash })
  if (matched.length === 0) return { ...location, kind: 'skipped' }
  return { ...location, kind: dryRun ? 'wouldClear' : 'cleared' }
}

/**
 * Reads the row's file and says whether it is the one the row names. A file that is absent is
 * `missing`; one that is not the recorded length, or does not hash to the digest, is `wrong`.
 */
async function checkFile(row: CandidateRow, store: BlobStore): Promise<FileCheck> {
  const bytes = await store.get(row.contentSha256)
  if (bytes === null) return 'missing'
  if (bytes.length !== row.byteSize || hashBytes(bytes) !== row.contentSha256) return 'wrong'
  return 'ok'
}

/**
 * The guard that matches the row only while its database copy still hashes to the digest on
 * the row. The same condition serves the dry run's read and the real run's update.
 */
function databaseCopyMatches(row: { imageHash: string; contentSha256: string }) {
  return and(
    eq(s.image.imageHash, row.imageHash),
    eq(s.image.contentSha256, row.contentSha256),
    dsql`encode(sha256(${s.image.content}), 'hex') = ${row.contentSha256}`,
  )
}
