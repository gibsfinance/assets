/**
 * @module db/servable-list
 * Which versions of a list may be served. One rule for every route that names a list by
 * provider and key, so the list, its sprite and anything else always answer from the same version.
 */
import { eq, sql as dsql, type SQL } from 'drizzle-orm'
import * as s from './schema'

/**
 * A condition on `list` that holds for the versions a reader may be served.
 *
 * Three rules, in the order they matter:
 *   1. A published version with members is served, as before.
 *   2. A published version with NO members is served when nothing newer is published.
 *      That is how a collector retires a list: it publishes an empty version, and
 *      without this rule the older version that still has members would answer in its
 *      place, so the retirement would change nothing readers see.
 *   3. An unpublished version is served only for a list that has never published. Once
 *      a list has a published version, an unpublished newer one is still filling, and
 *      serving it would answer with half a list (and cache that answer).
 *
 * Pair it with newest-first ordering on (major, minor, patch) to pick the version to serve.
 */
export const servableListVersion = (): SQL => {
  const hasTokens = dsql`EXISTS (SELECT 1 FROM ${s.listToken} WHERE ${eq(s.listToken.listId, s.list.listId)})`
  return dsql`(
    (${s.list.tokensCollectedAt} IS NOT NULL AND (${hasTokens} OR NOT EXISTS (
      SELECT 1 FROM ${s.list} newer
      WHERE newer.provider_id = ${s.list.providerId}
        AND newer.key = ${s.list.key}
        AND (newer.major, newer.minor, newer.patch) > (${s.list.major}, ${s.list.minor}, ${s.list.patch})
        AND newer.tokens_collected_at IS NOT NULL
    )))
    OR (${s.list.tokensCollectedAt} IS NULL AND ${hasTokens} AND NOT EXISTS (
      SELECT 1 FROM ${s.list} sibling
      WHERE sibling.provider_id = ${s.list.providerId}
        AND sibling.key = ${s.list.key}
        AND sibling.tokens_collected_at IS NOT NULL
    ))
  )`
}
