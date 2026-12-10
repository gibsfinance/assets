/**
 * @module ipfs/published-image-cids
 * The digest-to-CID lookup behind `logoAddresses=ipfs`: the CID of each published image.
 *
 * One query answers for a whole list. A digest with several image rows (a re-pin) gives the first
 * CID in CID order, so the answer does not change between requests. A digest with no row is absent
 * from the map, and its logo keeps its gib.show address.
 */
import { and, asc, eq } from 'drizzle-orm'
import type { DrizzleDB } from '../db/drizzle'
import * as s from '../db/schema'
import { textEqualsAny } from '../db/text-any'
import { IMAGE_KIND } from './published-kinds'

/** Options for {@link lookupPublishedImageCids}. */
export type PublishedImageCidOptions = {
  /** Defaults to the process's database, loaded on first use. Tests pass a stand-in. */
  database?: Pick<DrizzleDB, 'select'>
}

/**
 * Maps each digest that has a published image to its CID.
 *
 * @param sha256s The digests to look up. Empty gives an empty map without a query.
 * @param options See {@link PublishedImageCidOptions}.
 */
export async function lookupPublishedImageCids(
  sha256s: readonly string[],
  options: PublishedImageCidOptions = {},
): Promise<ReadonlyMap<string, string>> {
  const cids = new Map<string, string>()
  if (sha256s.length === 0) return cids
  const database = options.database ?? (await import('../db/drizzle')).getDrizzle()
  const rows = await database
    .select({ sha256: s.ipfsPublished.sha256, cid: s.ipfsPublished.cid })
    .from(s.ipfsPublished)
    .where(and(eq(s.ipfsPublished.kind, IMAGE_KIND), textEqualsAny(s.ipfsPublished.sha256, sha256s)))
    .orderBy(asc(s.ipfsPublished.cid))
  for (const row of rows) {
    if (!cids.has(row.sha256)) cids.set(row.sha256, row.cid)
  }
  return cids
}
