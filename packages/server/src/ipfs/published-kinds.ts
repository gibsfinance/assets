/**
 * @module ipfs/published-kinds
 * The kinds of content this server publishes to IPFS. Kept in a module with no imports, so that a
 * module which only reads or serves a kind does not load the publisher or the list builder.
 */

/** The `kind` a token list snapshot carries in `ipfs_published`. */
export const LIST_SNAPSHOT_KIND = 'list-snapshot'

/** The `kind` a published token logo carries. Only rasters are published (`ipfs-publishable.ts`). */
export const IMAGE_KIND = 'image'

/** The `kind` the NOTICE file carries. At most one notice is pinned at a time. */
export const NOTICE_KIND = 'notice'

/** The media type of the notice. Plain text, so a browser shows it rather than running it. */
export const NOTICE_CONTENT_TYPE = 'text/plain; charset=utf-8'
