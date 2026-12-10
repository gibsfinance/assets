/**
 * @module ipfs/publish-repository
 * The database side of IPFS publishing: the rows the publisher reads and writes, and the lookup
 * that `/ipfs/:cid` uses.
 *
 * `db/index.ts` and the database handle are loaded on first use. Importing them opens a connection
 * pool and the terminal renderer, which a module that only serves a request must not do before it
 * is asked.
 */
import { and, asc, eq, isNotNull, notExists, sql } from 'drizzle-orm'
import type { DrizzleDB } from '../db/drizzle'
import * as s from '../db/schema'
import { textEqualsAny } from '../db/text-any'
import type { SnapshotList, SnapshotTokenRow } from '../server/list/ipfs-snapshot'
import type { PublishableList, PublishRepository, StoredSnapshot } from './publish-lists'
import type { NoticeImage } from '../server/image/ipfs-notice'
import { IMAGE_KIND, LIST_SNAPSHOT_KIND, NOTICE_KIND } from './published-kinds'

/** What `/ipfs/:cid` needs to find the bytes behind a CID. */
export type PublishedObject = {
  sha256: string
  /** What the bytes are. `list-snapshot` for a token list. */
  kind: string
  /** The media type recorded at publish time, or null when the kind decides it. */
  contentType: string | null
}

/** One row of `ipfs_published`, as the image and notice publishers read it. */
export type PublishedObjectRow = {
  cid: string
  sha256: string
  kind: string
  contentType: string | null
}

/** What the publishers record for a pinned object. Times are milliseconds since the epoch. */
export type RecordedObject = {
  cid: string
  sha256: string
  kind: string
  byteSize: number
  contentType: string | null
  publishedAtMs: number
}

/** A stored file that a published image or notice names, for the orphan check. */
export type OrphanCandidate = { cid: string; sha256: string }

/** The repository the publisher uses, and the lookup the object route uses. */
export type PublishDatabase = PublishRepository & {
  findPublishedObject: (cid: string) => Promise<PublishedObject | null>
  /** Every row of one kind, in no particular order. */
  listPublishedObjects: (kind: string) => Promise<PublishedObjectRow[]>
  /** The pinned notice, or null when none is pinned. */
  currentNotice: () => Promise<PublishedObjectRow | null>
  /** Records a pinned object. A row with the same CID is left as it is. */
  recordPublishedObject: (row: RecordedObject) => Promise<void>
  /** Forgets a CID. Called only after the CID was unpinned. */
  deletePublishedObject: (cid: string) => Promise<void>
  /** One attribution input per digest, from the first list row that holds the image. */
  listImageAttribution: (sha256s: readonly string[]) => Promise<NoticeImage[]>
  /** Published images whose digest no stored image row names any more. */
  orphanedImageObjects: () => Promise<OrphanCandidate[]>
}

/** Options for {@link createPublishRepository}. */
export type PublishRepositoryOptions = {
  /** Defaults to the process's database. Tests pass a stand-in. */
  database?: Pick<DrizzleDB, 'select' | 'selectDistinct' | 'insert' | 'update' | 'delete'>
}

/** The database handle, loaded on first use. */
const loadDatabase = async (): Promise<Pick<DrizzleDB, 'select' | 'selectDistinct' | 'insert' | 'update' | 'delete'>> =>
  (await import('../db/drizzle')).getDrizzle()

/** The row `db.getLists` returns for a served version. */
type ServedListRow = Awaited<ReturnType<(typeof import('../db'))['getLists']>>[number]

const toMilliseconds = (value: Date): number => value.getTime()

/**
 * Builds the database side of IPFS publishing.
 *
 * @param options See {@link PublishRepositoryOptions}.
 * @returns The repository.
 */
export function createPublishRepository(options: PublishRepositoryOptions = {}): PublishDatabase {
  const handle = async () => options.database ?? (await loadDatabase())

  const listPublishableLists = async (): Promise<PublishableList[]> => {
    const database = await handle()
    const rows = await database
      .selectDistinct({ providerKey: s.provider.key, listKey: s.list.key })
      .from(s.list)
      .innerJoin(s.provider, eq(s.provider.providerId, s.list.providerId))
      .where(isNotNull(s.list.tokensCollectedAt))
    return rows
  }

  const currentList = async (providerKey: string, listKey: string): Promise<SnapshotList | null> => {
    const { getLists } = await import('../db')
    const served: ServedListRow[] = await getLists(providerKey, listKey)
    const row = served[0]
    if (row === undefined) return null
    const database = await handle()
    const [created] = await database
      .select({ createdAt: s.list.createdAt })
      .from(s.list)
      .where(eq(s.list.listId, row.listId))
      .limit(1)
    return {
      listId: row.listId,
      name: row.name,
      imageHash: row.imageHash,
      ext: row.ext,
      mode: row.mode,
      uri: row.uri,
      createdAt: created.createdAt,
      major: row.major,
      minor: row.minor,
      patch: row.patch,
    }
  }

  const listTokens = async (listId: string): Promise<SnapshotTokenRow[]> => {
    const { getTokensUnderListId } = await import('../db')
    const rows = await getTokensUnderListId()
      .where(eq(s.listToken.listId, listId))
      .orderBy(asc(s.listToken.listTokenOrderId))
    return rows as unknown as SnapshotTokenRow[]
  }

  const toStoredSnapshot = (row: {
    listId: string
    sha256: string
    cid: string
    publishedAt: Date
    unpinnedAt: Date | null
  }): StoredSnapshot => ({
    listId: row.listId,
    sha256: row.sha256,
    cid: row.cid,
    publishedAtMs: toMilliseconds(row.publishedAt),
    unpinnedAtMs: row.unpinnedAt === null ? null : toMilliseconds(row.unpinnedAt),
  })

  const snapshotColumns = {
    listId: s.listIpfsSnapshot.listId,
    sha256: s.listIpfsSnapshot.sha256,
    cid: s.listIpfsSnapshot.cid,
    publishedAt: s.listIpfsSnapshot.publishedAt,
    unpinnedAt: s.listIpfsSnapshot.unpinnedAt,
  }

  const snapshotsOfList = async (listId: string): Promise<StoredSnapshot[]> => {
    const database = await handle()
    const rows = await database
      .select(snapshotColumns)
      .from(s.listIpfsSnapshot)
      .where(eq(s.listIpfsSnapshot.listId, listId))
    return rows.map(toStoredSnapshot)
  }

  const allSnapshots = async (): Promise<StoredSnapshot[]> => {
    const database = await handle()
    const rows = await database.select(snapshotColumns).from(s.listIpfsSnapshot)
    return rows.map(toStoredSnapshot)
  }

  const publishedColumns = {
    cid: s.ipfsPublished.cid,
    sha256: s.ipfsPublished.sha256,
    kind: s.ipfsPublished.kind,
    contentType: s.ipfsPublished.contentType,
  }

  const listPublishedObjects = async (kind: string): Promise<PublishedObjectRow[]> => {
    const database = await handle()
    return database.select(publishedColumns).from(s.ipfsPublished).where(eq(s.ipfsPublished.kind, kind))
  }

  const currentNotice = async (): Promise<PublishedObjectRow | null> => {
    const database = await handle()
    const [row] = await database
      .select(publishedColumns)
      .from(s.ipfsPublished)
      .where(eq(s.ipfsPublished.kind, NOTICE_KIND))
      .limit(1)
    return row ?? null
  }

  const recordPublishedObject = async (row: RecordedObject): Promise<void> => {
    const database = await handle()
    await database
      .insert(s.ipfsPublished)
      .values({
        cid: row.cid,
        sha256: row.sha256,
        kind: row.kind,
        byteSize: row.byteSize,
        contentType: row.contentType,
        publishedAt: new Date(row.publishedAtMs),
      })
      .onConflictDoNothing()
  }

  const deletePublishedObject = async (cid: string): Promise<void> => {
    const database = await handle()
    await database.delete(s.ipfsPublished).where(eq(s.ipfsPublished.cid, cid))
  }

  const listImageAttribution = async (sha256s: readonly string[]): Promise<NoticeImage[]> => {
    if (sha256s.length === 0) return []
    const database = await handle()
    const rows = await database
      .select({
        sha256: s.image.contentSha256,
        uri: s.image.uri,
        providerKey: s.provider.key,
        entryLicense: s.listToken.license,
        listLicense: s.list.license,
        listLicenseUrl: s.list.licenseUrl,
        listAttribution: s.list.attribution,
      })
      .from(s.image)
      .leftJoin(s.listToken, eq(s.listToken.imageHash, s.image.imageHash))
      .leftJoin(s.list, eq(s.list.listId, s.listToken.listId))
      .leftJoin(s.provider, eq(s.provider.providerId, s.list.providerId))
      .where(textEqualsAny(s.image.contentSha256, sha256s))
      .orderBy(asc(s.image.contentSha256), asc(s.image.imageHash), asc(s.listToken.listTokenId))
    return firstAttributionPerSha(rows)
  }

  const orphanedImageObjects = async (): Promise<OrphanCandidate[]> => {
    const database = await handle()
    const storedFileNamed = database
      .select({ one: sql`1` })
      .from(s.image)
      .where(eq(s.image.contentSha256, s.ipfsPublished.sha256))
    return database
      .select({ cid: s.ipfsPublished.cid, sha256: s.ipfsPublished.sha256 })
      .from(s.ipfsPublished)
      .where(and(eq(s.ipfsPublished.kind, IMAGE_KIND), notExists(storedFileNamed)))
  }

  const recordSnapshot = async (snapshot: {
    listId: string
    sha256: string
    cid: string
    byteSize: number
    publishedAtMs: number
  }): Promise<void> => {
    const database = await handle()
    const publishedAt = new Date(snapshot.publishedAtMs)
    await recordPublishedObject({
      cid: snapshot.cid,
      sha256: snapshot.sha256,
      kind: LIST_SNAPSHOT_KIND,
      byteSize: snapshot.byteSize,
      contentType: null,
      publishedAtMs: snapshot.publishedAtMs,
    })
    await database
      .insert(s.listIpfsSnapshot)
      .values({ listId: snapshot.listId, sha256: snapshot.sha256, cid: snapshot.cid, publishedAt })
      .onConflictDoUpdate({
        target: [s.listIpfsSnapshot.listId, s.listIpfsSnapshot.sha256],
        set: { cid: snapshot.cid, publishedAt, unpinnedAt: null },
      })
  }

  const markUnpinned = async (snapshot: { listId: string; sha256: string; unpinnedAtMs: number }): Promise<void> => {
    const database = await handle()
    await database
      .update(s.listIpfsSnapshot)
      .set({ unpinnedAt: new Date(snapshot.unpinnedAtMs) })
      .where(and(eq(s.listIpfsSnapshot.listId, snapshot.listId), eq(s.listIpfsSnapshot.sha256, snapshot.sha256)))
  }

  const findPublishedObject = async (cid: string): Promise<PublishedObject | null> => {
    const database = await handle()
    const [row] = await database
      .select({
        sha256: s.ipfsPublished.sha256,
        kind: s.ipfsPublished.kind,
        contentType: s.ipfsPublished.contentType,
      })
      .from(s.ipfsPublished)
      .where(eq(s.ipfsPublished.cid, cid))
      .limit(1)
    return row ?? null
  }

  return {
    listPublishableLists,
    currentList,
    listTokens,
    snapshotsOfList,
    allSnapshots,
    recordSnapshot,
    markUnpinned,
    findPublishedObject,
    listPublishedObjects,
    currentNotice,
    recordPublishedObject,
    deletePublishedObject,
    listImageAttribution,
    orphanedImageObjects,
  }
}

/** Keeps the first row of each digest. The rows arrive in a fixed order, so the choice is stable. */
const firstAttributionPerSha = (
  rows: readonly {
    sha256: string | null
    uri: string
    providerKey: string | null
    entryLicense: string | null
    listLicense: string | null
    listLicenseUrl: string | null
    listAttribution: string | null
  }[],
): NoticeImage[] => {
  const seen = new Set<string>()
  const images: NoticeImage[] = []
  for (const row of rows) {
    if (row.sha256 === null || seen.has(row.sha256)) continue
    seen.add(row.sha256)
    images.push({
      providerKey: row.providerKey,
      uri: row.uri,
      entryLicense: row.entryLicense,
      listLicense: row.listLicense,
      listLicenseUrl: row.listLicenseUrl,
      listAttribution: row.listAttribution,
    })
  }
  return images
}
