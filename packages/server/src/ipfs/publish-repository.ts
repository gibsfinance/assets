/**
 * @module ipfs/publish-repository
 * The database side of IPFS publishing: the rows the publisher reads and writes, and the lookup
 * that `/ipfs/:cid` uses.
 *
 * `db/index.ts` and the database handle are loaded on first use. Importing them opens a connection
 * pool and the terminal renderer, which a module that only serves a request must not do before it
 * is asked.
 */
import { and, asc, eq, isNotNull } from 'drizzle-orm'
import type { DrizzleDB } from '../db/drizzle'
import * as s from '../db/schema'
import type { SnapshotList, SnapshotTokenRow } from '../server/list/ipfs-snapshot'
import type { PublishableList, PublishRepository, StoredSnapshot } from './publish-lists'
import { LIST_SNAPSHOT_KIND } from './published-kinds'

/** What `/ipfs/:cid` needs to find the bytes behind a CID. */
export type PublishedObject = {
  sha256: string
  /** What the bytes are. `list-snapshot` for a token list. */
  kind: string
  /** The media type recorded at publish time, or null when the kind decides it. */
  contentType: string | null
}

/** The repository the publisher uses, and the lookup the object route uses. */
export type PublishDatabase = PublishRepository & {
  findPublishedObject: (cid: string) => Promise<PublishedObject | null>
}

/** Options for {@link createPublishRepository}. */
export type PublishRepositoryOptions = {
  /** Defaults to the process's database. Tests pass a stand-in. */
  database?: Pick<DrizzleDB, 'select' | 'selectDistinct' | 'insert' | 'update'>
}

/** The database handle, loaded on first use. */
const loadDatabase = async (): Promise<Pick<DrizzleDB, 'select' | 'selectDistinct' | 'insert' | 'update'>> =>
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

  const recordSnapshot = async (snapshot: {
    listId: string
    sha256: string
    cid: string
    byteSize: number
    publishedAtMs: number
  }): Promise<void> => {
    const database = await handle()
    const publishedAt = new Date(snapshot.publishedAtMs)
    await database
      .insert(s.ipfsPublished)
      .values({
        cid: snapshot.cid,
        sha256: snapshot.sha256,
        kind: LIST_SNAPSHOT_KIND,
        byteSize: snapshot.byteSize,
        publishedAt,
      })
      .onConflictDoNothing()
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
  }
}
