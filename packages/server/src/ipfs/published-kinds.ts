/**
 * @module ipfs/published-kinds
 * The kinds of content this server publishes to IPFS. Kept in a module with no imports, so that a
 * module which only reads or serves a kind does not load the publisher or the list builder.
 */

/** The `kind` a token list snapshot carries in `ipfs_published`. */
export const LIST_SNAPSHOT_KIND = 'list-snapshot'
