import {
  pgTable,
  integer,
  timestamp,
  index,
  unique,
  text,
  foreignKey,
  jsonb,
  smallint,
  boolean,
  bigint,
  uuid,
  primaryKey,
  customType,
  doublePrecision,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import type { CollectPassIpfs, FailureReasons } from '../collect/pass-record'

// ---------------------------------------------------------------------------
// Custom types for PostgreSQL extensions
// ---------------------------------------------------------------------------

/** bytea columns — stored as Buffer in Node.js */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea'
  },
})

/** citext columns — case-insensitive text (requires citext extension) */
const citext = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'citext'
  },
})

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

export const provider = pgTable(
  'provider',
  {
    providerId: text('provider_id').primaryKey().notNull(),
    key: text().notNull(),
    name: text().default(''),
    description: text().default(''),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  // No standalone index on `key`: `provider_key_unique` already indexes it, so a second
  // one is never chosen by the planner and only costs write maintenance. Dropped from the
  // database in migration 0013, which lists the reasoning for all twenty such indexes.
  (table) => [unique('provider_key_unique').on(table.key)],
)

export const image = pgTable(
  'image',
  {
    imageHash: text('image_hash').primaryKey().notNull(),
    /**
     * The stored bytes, after sanitizing. Null once the bytes live only in the image store
     * (see `image-store/`): read through `loadImageBytes`, never directly. Empty for a
     * link-only row.
     */
    content: bytea('content'),
    /**
     * sha256 of the stored bytes in lowercase hexadecimal, which is also the name of the
     * file in the image store. Null for a link-only row (no bytes) and for a row that has
     * not been exported yet. Not unique: the same picture under two addresses is two rows
     * and one file.
     */
    contentSha256: text('content_sha256'),
    /** Length of the stored bytes. 0 for a link-only row. Null until the row is exported. */
    byteSize: integer('byte_size'),
    uri: text().notNull(),
    ext: text().notNull(),
    mode: text().notNull(),
    createdAt: timestamp('created_at', { precision: 3, withTimezone: true, mode: 'string' }).default(
      sql`CURRENT_TIMESTAMP`,
    ),
  },
  (table) => [
    index().using('btree', table.ext.asc().nullsLast().op('text_ops')),
    index().using('btree', table.mode.asc().nullsLast().op('text_ops')),
    index().using('btree', table.uri.asc().nullsLast().op('text_ops')),
    index('image_content_sha256_index').using('btree', table.contentSha256.asc().nullsLast().op('text_ops')),
  ],
)

export const network = pgTable(
  'network',
  {
    networkId: text('network_id').primaryKey().notNull(),
    type: text().notNull(),
    chainId: text('chain_id').notNull(),
    // Display name from the ethereum-lists registry ("Ethereum Mainnet"), written by
    // the chainlist collector. Nullable: most networks arrive via a token-list
    // collector that only knows a chain id, and the registry itself ships chains with
    // no name. Consumers fall back to the UI's own name map, so a null is a missing
    // label rather than a broken row.
    name: text(),
    // The registry's longer prose label ("Ethereum Testnet Sepolia"). Only ~11% of
    // chains ship one, so this is null far more often than name — but it is the only
    // place a testnet named after a codename ("Adiri") says so, and clients classify
    // testnets from it. Not shown to users; name is the display field.
    title: text(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    imageHash: text('image_hash'),
    // Which collector supplied the icon currently in image_hash. Six collectors write
    // network icons and the write used to be unconditional, so the last one to run won
    // — which is why two deployments collecting the same chains ended up serving
    // different icons. Priority comes from the order of the `collectables` map, where
    // chainlist and cryptocurrency-icons are deliberately kept last as fallbacks; this
    // column is what lets a write check whether it actually outranks the incumbent.
    // Null means the icon predates this column, and any known collector may replace it.
    imageProviderKey: text('image_provider_key'),
  },
  (table) => [
    index('network_chainid_index').using('btree', table.chainId.asc().nullsLast().op('text_ops')),
    index('network_imagehash_index').using('btree', table.imageHash.asc().nullsLast().op('text_ops')),
    index().using('btree', table.type.asc().nullsLast().op('text_ops')),
    foreignKey({
      columns: [table.imageHash],
      foreignColumns: [image.imageHash],
      name: 'network_imagehash_foreign',
    }),
  ],
)

export const token = pgTable(
  'token',
  {
    networkId: text('network_id').notNull(),
    providedId: citext('provided_id').notNull(),
    name: text().notNull(),
    symbol: text().notNull(),
    decimals: smallint()
      .default(sql`'0'`)
      .notNull(),
    type: text().default('unknown').notNull(),
    createdAt: timestamp('created_at', { precision: 3, withTimezone: true, mode: 'string' }).default(
      sql`CURRENT_TIMESTAMP`,
    ),
    tokenId: text('token_id').primaryKey().notNull(),
  },
  (table) => [
    index().using('btree', table.decimals.asc().nullsLast().op('int2_ops')),
    index().using('btree', table.name.asc().nullsLast().op('text_ops')),
    index('idx_token_network_token').using(
      'btree',
      table.networkId.asc().nullsLast().op('text_ops'),
      table.tokenId.asc().nullsLast().op('text_ops'),
    ),
    index('token_providedid_index').using('btree', table.providedId.asc().nullsLast().op('citext_ops')),
    index().using('btree', table.symbol.asc().nullsLast().op('text_ops')),
    index().using('btree', table.type.asc().nullsLast().op('text_ops')),
    // Substring search for GET /list/search. The btree indexes above answer a prefix but
    // not a `%term%` match, so without these the search predicate scans the whole table.
    // Declared here so the drizzle snapshot keeps describing the real database — the
    // migration that creates them (0016) has to be hand-written, because it guards both
    // the extension install and the index creation behind a database that may not grant
    // CREATE EXTENSION, and drizzle-kit emits neither guard.
    index('token_name_trgm_index').using('gin', sql`${table.name} gin_trgm_ops`),
    index('token_symbol_trgm_index').using('gin', sql`${table.symbol} gin_trgm_ops`),
    unique('token_network_provided_unique').on(table.networkId, table.providedId),
    foreignKey({
      columns: [table.networkId],
      foreignColumns: [network.networkId],
      name: 'token_networkid_foreign',
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
  ],
)

export const list = pgTable(
  'list',
  {
    providerId: text('provider_id').notNull(),
    networkId: text('network_id'),
    key: text().default('default').notNull(),
    name: text(),
    description: text(),
    patch: smallint()
      .default(sql`'0'`)
      .notNull(),
    minor: smallint()
      .default(sql`'0'`)
      .notNull(),
    major: smallint()
      .default(sql`'0'`)
      .notNull(),
    imageHash: text('image_hash'),
    listId: text('list_id').primaryKey().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    default: boolean().default(false).notNull(),
    /**
     * When this version last finished writing its `list_token` rows — the publish
     * marker that decides whether readers may see it.
     *
     * `list_id` is a hash of (provider_id, key, major, minor, patch), so a version
     * bump inserts a brand-new empty row rather than updating the old one. Collection
     * then fills it in over minutes to hours. Null means "still filling"; readers fall
     * back to the last version that carries a timestamp. `collect()` sets it in a
     * single-row update once it has walked the whole token list, which is what makes
     * the switchover atomic even though the rows behind it were written piecemeal.
     */
    tokensCollectedAt: timestamp('tokens_collected_at', { withTimezone: true, mode: 'string' }),
    /**
     * The licence this list's PUBLISHER distributes its own work under — a
     * Software-Package-Data-Exchange identifier such as `MIT`, or null when
     * unknown. This is the list-level truth `packages/server/src/server/image/attribution.ts`
     * defaults from its registry by provider key, and a collector may override
     * per list (see `insertList`) when one provider publishes lists under more
     * than one licence. Null means unknown, never "no licence" — an absent fact,
     * not a negative one.
     */
    license: text(),
    /** Where to read the full text of `license`, or null when there is none to point to. */
    licenseUrl: text('license_url'),
    /** The copyright or attribution notice `license` requires travel with a copy, or null. */
    attribution: text(),
  },
  (table) => [
    index('list_imagehash_index').using('btree', table.imageHash.asc().nullsLast().op('text_ops')),
    index().using('btree', table.key.asc().nullsLast().op('text_ops')),
    index('list_networkid_index').using('btree', table.networkId.asc().nullsLast().op('text_ops')),
    index('list_providerid_index').using('btree', table.providerId.asc().nullsLast().op('text_ops')),
    /**
     * Serves latestListVersionSql: "is there a finished, newer version of this
     * (provider, key)?" With only list_providerid_index, each probe read every list the
     * provider has on every network, and the by-address image route runs one probe per
     * candidate row — about three seconds for popular tokens on staging.
     */
    index('list_provider_key_version_index')
      .using(
        'btree',
        table.providerId.asc().nullsLast().op('text_ops'),
        table.key.asc().nullsLast().op('text_ops'),
        table.major.asc().nullsLast().op('int2_ops'),
        table.minor.asc().nullsLast().op('int2_ops'),
        table.patch.asc().nullsLast().op('int2_ops'),
      )
      .where(sql`${table.tokensCollectedAt} IS NOT NULL`),
    foreignKey({
      columns: [table.providerId],
      foreignColumns: [provider.providerId],
      name: 'list_providerid_foreign',
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    foreignKey({
      columns: [table.networkId],
      foreignColumns: [network.networkId],
      name: 'list_networkid_foreign',
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    foreignKey({
      columns: [table.imageHash],
      foreignColumns: [image.imageHash],
      name: 'list_imagehash_foreign',
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
  ],
)

export const listToken = pgTable(
  'list_token',
  {
    tokenId: text('token_id').notNull(),
    listId: text('list_id').notNull(),
    imageHash: text('image_hash'),
    listTokenId: text('list_token_id').primaryKey().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    listTokenOrderId: integer('list_token_order_id').notNull(),
    /**
     * The EFFECTIVE licence of THIS entry's image, decided once at collection time
     * (see `packages/server/src/server/image/attribution.ts`'s `effectiveEntryLicense`)
     * and never recomputed from `image.uri` afterward — that column can be overwritten
     * by a later, unrelated list sharing the same content-addressed image, so it cannot
     * answer "which address did THIS list use". Null means unknown: either the address
     * was never verified as anyone's own artwork, or this row predates the column and
     * awaits its next collection run.
     */
    license: text(),
  },
  (table) => [
    index('list_token_imagehash_index').using('btree', table.imageHash.asc().nullsLast().op('text_ops')),
    index('list_token_listid_index').using('btree', table.listId.asc().nullsLast().op('text_ops')),
    index('idx_list_token_token_list').using(
      'btree',
      table.tokenId.asc().nullsLast().op('text_ops'),
      table.listId.asc().nullsLast().op('text_ops'),
    ),
    foreignKey({
      columns: [table.tokenId],
      foreignColumns: [token.tokenId],
      name: 'list_token_tokenid_foreign',
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    foreignKey({
      columns: [table.listId],
      foreignColumns: [list.listId],
      name: 'list_token_listid_foreign',
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    foreignKey({
      columns: [table.imageHash],
      foreignColumns: [image.imageHash],
      name: 'list_token_imagehash_foreign',
    }),
  ],
)

export const link = pgTable(
  'link',
  {
    uri: text().primaryKey().notNull(),
    imageHash: text('image_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (table) => [
    index('link_imagehash_index').using('btree', table.imageHash.asc().nullsLast().op('text_ops')),
    // No index on `uri`: it is the primary key, so `link_pkey` already covers it.
    // Dropped from the database in migration 0013.
    foreignKey({
      columns: [table.imageHash],
      foreignColumns: [image.imageHash],
      name: 'link_imagehash_foreign',
    }),
  ],
)

export const tag = pgTable(
  'tag',
  {
    providerId: text('provider_id').notNull(),
    key: text().notNull(),
    name: text().notNull(),
    description: text().default('').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (table) => [
    index().using('btree', table.description.asc().nullsLast().op('text_ops')),
    index().using('btree', table.key.asc().nullsLast().op('text_ops')),
    index().using('btree', table.name.asc().nullsLast().op('text_ops')),
    foreignKey({
      columns: [table.providerId],
      foreignColumns: [provider.providerId],
      name: 'tag_providerid_foreign',
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    primaryKey({ columns: [table.providerId, table.key], name: 'tag_pkey' }),
  ],
)

export const listTag = pgTable(
  'list_tag',
  {
    providerId: text('provider_id').notNull(),
    listId: text('list_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (table) => [
    index('list_tag_listid_index').using('btree', table.listId.asc().nullsLast().op('text_ops')),
    index('list_tag_providerid_index').using('btree', table.providerId.asc().nullsLast().op('text_ops')),
    foreignKey({
      columns: [table.providerId],
      foreignColumns: [provider.providerId],
      name: 'list_tag_providerid_foreign',
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    foreignKey({
      columns: [table.listId],
      foreignColumns: [list.listId],
      name: 'list_tag_listid_foreign',
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
  ],
)

export const metadata = pgTable(
  'metadata',
  {
    providerId: text('provider_id').notNull(),
    networkId: text('network_id'),
    listId: text('list_id'),
    providedId: citext('provided_id'),
    metadataId: text('metadata_id').primaryKey().notNull(),
    value: jsonb().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (table) => [
    index('metadata_listid_index').using('btree', table.listId.asc().nullsLast().op('text_ops')),
    index('metadata_networkid_index').using('btree', table.networkId.asc().nullsLast().op('text_ops')),
    index('metadata_providedid_index').using('btree', table.providedId.asc().nullsLast().op('citext_ops')),
    index('metadata_providerid_index').using('btree', table.providerId.asc().nullsLast().op('text_ops')),
    foreignKey({
      columns: [table.providerId],
      foreignColumns: [provider.providerId],
      name: 'metadata_providerid_foreign',
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    foreignKey({
      columns: [table.networkId],
      foreignColumns: [network.networkId],
      name: 'metadata_networkid_foreign',
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    foreignKey({
      columns: [table.listId],
      foreignColumns: [list.listId],
      name: 'metadata_listid_foreign',
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
  ],
)

export const listOrder = pgTable(
  'list_order',
  {
    providerId: text('provider_id').notNull(),
    key: text().notNull(),
    type: text().notNull(),
    name: text(),
    description: text(),
    listOrderId: text('list_order_id').primaryKey().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (table) => [
    index().using('btree', table.key.asc().nullsLast().op('text_ops')),
    index('list_order_providerid_index').using('btree', table.providerId.asc().nullsLast().op('text_ops')),
    index().using('btree', table.type.asc().nullsLast().op('text_ops')),
    foreignKey({
      columns: [table.providerId],
      foreignColumns: [provider.providerId],
      name: 'list_order_providerid_foreign',
    }),
  ],
)

export const listOrderItem = pgTable(
  'list_order_item',
  {
    listOrderId: text('list_order_id').notNull(),
    listKey: text('list_key').notNull(),
    providerId: text('provider_id').notNull(),
    listId: text('list_id'),
    ranking: bigint({ mode: 'number' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (table) => [
    index('list_order_item_listid_index').using('btree', table.listId.asc().nullsLast().op('text_ops')),
    index('list_order_item_listkey_index').using('btree', table.listKey.asc().nullsLast().op('text_ops')),
    index('list_order_item_providerid_index').using('btree', table.providerId.asc().nullsLast().op('text_ops')),
    index().using('btree', table.ranking.asc().nullsLast().op('int8_ops')),
    index('idx_list_order_item_join').using(
      'btree',
      table.listOrderId.asc().nullsLast().op('text_ops'),
      table.providerId.asc().nullsLast().op('text_ops'),
      table.listKey.asc().nullsLast().op('text_ops'),
    ),
    foreignKey({
      columns: [table.listOrderId],
      foreignColumns: [listOrder.listOrderId],
      name: 'list_order_item_listorderid_foreign',
    }),
    foreignKey({
      columns: [table.providerId],
      foreignColumns: [provider.providerId],
      name: 'list_order_item_providerid_foreign',
    }),
    foreignKey({
      columns: [table.listId],
      foreignColumns: [list.listId],
      name: 'list_order_item_listid_foreign',
    }),
    primaryKey({ columns: [table.listOrderId, table.ranking], name: 'list_order_item_pkey' }),
  ],
)

export const bridge = pgTable(
  'bridge',
  {
    type: text().notNull(),
    providerId: text('provider_id').notNull(),
    homeNetworkId: text('home_network_id').notNull(),
    homeAddress: citext('home_address').notNull(),
    foreignNetworkId: text('foreign_network_id').notNull(),
    foreignAddress: citext('foreign_address').notNull(),
    bridgeId: text('bridge_id').primaryKey().notNull(),
    currentForeignBlockNumber: bigint('current_foreign_block_number', { mode: 'number' })
      .default(sql`'0'`)
      .notNull(),
    currentHomeBlockNumber: bigint('current_home_block_number', { mode: 'number' })
      .default(sql`'0'`)
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    bridgeLinkOrderId: integer('bridge_link_order_id').default(0).notNull(),
  },
  (table) => [
    index('bridge_currentforeignblocknumber_index').using(
      'btree',
      table.currentForeignBlockNumber.asc().nullsLast().op('int8_ops'),
    ),
    index('bridge_currenthomeblocknumber_index').using(
      'btree',
      table.currentHomeBlockNumber.asc().nullsLast().op('int8_ops'),
    ),
    index('bridge_foreignaddress_index').using('btree', table.foreignAddress.asc().nullsLast().op('citext_ops')),
    index('bridge_foreignnetworkid_index').using('btree', table.foreignNetworkId.asc().nullsLast().op('text_ops')),
    index('bridge_homeaddress_index').using('btree', table.homeAddress.asc().nullsLast().op('citext_ops')),
    index('bridge_homenetworkid_index').using('btree', table.homeNetworkId.asc().nullsLast().op('text_ops')),
    index('bridge_providerid_index').using('btree', table.providerId.asc().nullsLast().op('text_ops')),
    index().using('btree', table.type.asc().nullsLast().op('text_ops')),
    foreignKey({
      columns: [table.providerId],
      foreignColumns: [provider.providerId],
      name: 'bridge_providerid_foreign',
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    foreignKey({
      columns: [table.homeNetworkId],
      foreignColumns: [network.networkId],
      name: 'bridge_homenetworkid_foreign',
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    foreignKey({
      columns: [table.foreignNetworkId],
      foreignColumns: [network.networkId],
      name: 'bridge_foreignnetworkid_foreign',
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
  ],
)

export const bridgeLink = pgTable(
  'bridge_link',
  {
    bridgeLinkId: text('bridge_link_id').primaryKey().notNull(),
    nativeTokenId: text('native_token_id').notNull(),
    bridgedTokenId: text('bridged_token_id').notNull(),
    bridgeId: text('bridge_id').notNull(),
    transactionHash: text('transaction_hash').notNull(),
  },
  (table) => [
    index('bridge_link_bridgedtokenid_index').using('btree', table.bridgedTokenId.asc().nullsLast().op('text_ops')),
    index('bridge_link_bridgeid_index').using('btree', table.bridgeId.asc().nullsLast().op('text_ops')),
    index('bridge_link_nativetokenid_index').using('btree', table.nativeTokenId.asc().nullsLast().op('text_ops')),
    index('bridge_link_transactionhash_index').using('btree', table.transactionHash.asc().nullsLast().op('text_ops')),
    foreignKey({
      columns: [table.nativeTokenId],
      foreignColumns: [token.tokenId],
      name: 'bridge_link_nativetokenid_foreign',
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    foreignKey({
      columns: [table.bridgedTokenId],
      foreignColumns: [token.tokenId],
      name: 'bridge_link_bridgedtokenid_foreign',
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    foreignKey({
      columns: [table.bridgeId],
      foreignColumns: [bridge.bridgeId],
      name: 'bridge_link_bridgeid_foreign',
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
  ],
)

export const headerLink = pgTable(
  'header_link',
  {
    listTokenId: text('list_token_id').primaryKey().notNull(),
    imageHash: text('image_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (table) => [
    index('header_link_imagehash_index').using('btree', table.imageHash.asc().nullsLast().op('text_ops')),
    foreignKey({
      columns: [table.listTokenId],
      foreignColumns: [listToken.listTokenId],
      name: 'header_link_listtokenid_foreign',
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
    foreignKey({
      columns: [table.imageHash],
      foreignColumns: [image.imageHash],
      name: 'header_link_imagehash_foreign',
    })
      .onUpdate('cascade')
      .onDelete('cascade'),
  ],
)

export const cacheRequest = pgTable(
  'cache_request',
  {
    key: text().primaryKey().notNull(),
    value: text().notNull(),
    expiresAt: timestamp('expires_at', { precision: 3, withTimezone: true, mode: 'string' }).default(
      sql`CURRENT_TIMESTAMP`,
    ),
  },
  // No index on `key`: it is the primary key, so `cache_request_pkey` already covers it.
  // Dropped from the database in migration 0013.
)

export const imageVariant = pgTable(
  'image_variant',
  {
    imageHash: text('image_hash').notNull(),
    width: integer().notNull(),
    height: integer().notNull(),
    format: text().notNull(),
    content: bytea('content').notNull(),
    accessCount: integer('access_count').default(1).notNull(),
    createdAt: timestamp('created_at', { precision: 3, withTimezone: true, mode: 'string' }).default(
      sql`CURRENT_TIMESTAMP`,
    ),
    lastAccessedAt: timestamp('last_accessed_at', { precision: 3, withTimezone: true, mode: 'string' }).default(
      sql`CURRENT_TIMESTAMP`,
    ),
  },
  (table) => [
    index('idx_image_variant_prune').using(
      'btree',
      table.accessCount.asc().nullsLast().op('int4_ops'),
      table.lastAccessedAt.asc().nullsLast().op('timestamptz_ops'),
    ),
    foreignKey({
      columns: [table.imageHash],
      foreignColumns: [image.imageHash],
      name: 'image_variant_imagehash_foreign',
    }),
    primaryKey({ columns: [table.imageHash, table.width, table.height, table.format], name: 'image_variant_pkey' }),
  ],
)

export const listSubmission = pgTable(
  'list_submission',
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    url: text().notNull(),
    name: text().notNull(),
    description: text().default(''),
    submittedBy: text('submitted_by').notNull(),
    status: text().default('pending').notNull(),
    providerKey: text('provider_key').notNull(),
    listKey: text('list_key').notNull(),
    imageMode: text('image_mode').default('auto').notNull(),
    failCount: integer('fail_count').default(0).notNull(),
    subscriberCount: integer('subscriber_count').default(0).notNull(),
    lastContentHash: text('last_content_hash'),
    lastFetchedAt: timestamp('last_fetched_at', { withTimezone: true, mode: 'string' }),
    lastAccessedAt: timestamp('last_accessed_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  // `status` and `submittedBy` are indexed because nothing else covers them. `providerKey`
  // and `url` are not: the two unique constraints below already index them — `url` exactly,
  // `providerKey` as the leading column of a composite. Both standalone indexes were
  // dropped from the database in migration 0013.
  (table) => [
    index().using('btree', table.status.asc().nullsLast().op('text_ops')),
    index().using('btree', table.submittedBy.asc().nullsLast().op('text_ops')),
    unique('list_submission_url_unique').on(table.url),
    unique('list_submission_provider_key_list_key_unique').on(table.providerKey, table.listKey),
  ],
)

/**
 * Where each blob of the IPFS image store lives. A blob is named by the sha256 of its bytes and
 * IPFS names content by a CID, which is not that hash once a file is split into blocks, so this
 * table is the only place the one name maps to the other. It also holds what IPFS cannot answer
 * for `stat` and `list`: how long a blob is and when it was last written or reused. Rows exist
 * only when the store is configured as `ipfs`.
 */
export const imageStoreCid = pgTable('image_store_cid', {
  /** sha256 of the stored bytes, 64 lowercase hexadecimal characters. */
  sha256: text().primaryKey().notNull(),
  /** The IPFS content identifier the pinning service returned for those bytes. */
  cid: text().notNull(),
  byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
  /** When the blob was last written or reused. `images gc` reads it. */
  modifiedAt: timestamp('modified_at', { precision: 3, withTimezone: true, mode: 'date' })
    .default(sql`CURRENT_TIMESTAMP`)
    .notNull(),
})

/**
 * Every object this server has pinned to IPFS, by content identifier. `sha256` names the same
 * bytes in the image store, so `/ipfs/:cid` can serve them from our own store and check them
 * against the digest. `kind` says what the bytes are: `list-snapshot` in phase 1, and raster
 * images and the notice file join it in phase 2.
 */
export const ipfsPublished = pgTable(
  'ipfs_published',
  {
    cid: text().primaryKey().notNull(),
    sha256: text().notNull(),
    kind: text().notNull(),
    byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
    publishedAt: timestamp('published_at', { precision: 3, withTimezone: true, mode: 'date' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    /** The media type `/ipfs/:cid` sends the bytes as. Null for list snapshots, which use the kind's type. */
    contentType: text('content_type'),
  },
  (table) => [index('ipfs_published_sha256_index').on(table.sha256)],
)

/**
 * The IPFS snapshots of a token list, one row per snapshot. The publisher never unpins a snapshot.
 * `unpinned_at` is set only on rows that an earlier retention rule unpinned, and says when; those rows stay for history.
 * `(list_id, sha256)` is unique: the same bytes are one snapshot of one list.
 */
export const listIpfsSnapshot = pgTable(
  'list_ipfs_snapshot',
  {
    listId: text('list_id').notNull(),
    sha256: text().notNull(),
    cid: text().notNull(),
    publishedAt: timestamp('published_at', { precision: 3, withTimezone: true, mode: 'date' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    unpinnedAt: timestamp('unpinned_at', { precision: 3, withTimezone: true, mode: 'date' }),
  },
  (table) => [
    unique('list_ipfs_snapshot_list_sha256_unique').on(table.listId, table.sha256),
    index('list_ipfs_snapshot_list_id_index').on(table.listId, table.publishedAt),
  ],
)

/**
 * The IPFS gateway scores (`@gibs/utils` `gateway-score.ts`), one row per gateway origin. The collector loads them at
 * the start of a pass and saves them at the end, so a refusing gateway stays paused across passes. `paused_until` is
 * null when the gateway is not paused. `updated_at` is the time of its last counted outcome.
 */
export const ipfsGatewayScore = pgTable('ipfs_gateway_score', {
  origin: text().primaryKey().notNull(),
  refusalsInRow: integer('refusals_in_row').default(0).notNull(),
  pauseMs: integer('pause_ms').default(0).notNull(),
  pausedUntil: timestamp('paused_until', { precision: 3, withTimezone: true, mode: 'date' }),
  reliability: doublePrecision().default(1).notNull(),
  averageMs: doublePrecision('average_ms'),
  servedCount: bigint('served_count', { mode: 'number' }).default(0).notNull(),
  refusedCount: bigint('refused_count', { mode: 'number' }).default(0).notNull(),
  updatedAt: timestamp('updated_at', { precision: 3, withTimezone: true, mode: 'date' })
    .default(sql`CURRENT_TIMESTAMP`)
    .notNull(),
})

/**
 * One row per collection pass, written when the pass ends (`collect/pass-record.ts`). `failed_providers`
 * names the providers whose collection threw. `crashed` says the pass stopped before every provider ran.
 * `interval_seconds` is the pause the pass was set to, or null when it was not set. `ipfs` holds each
 * publishing step's outcome: null when the step did not run, `"failed"` when it threw, else the failure
 * count it reported.
 */
export const collectPass = pgTable(
  'collect_pass',
  {
    id: bigint({ mode: 'number' }).generatedAlwaysAsIdentity().primaryKey(),
    startedAt: timestamp('started_at', { precision: 3, withTimezone: true, mode: 'date' }).notNull(),
    endedAt: timestamp('ended_at', { precision: 3, withTimezone: true, mode: 'date' }).notNull(),
    intervalSeconds: integer('interval_seconds'),
    failedProviders: text('failed_providers')
      .array()
      .default(sql`'{}'`)
      .notNull(),
    failureReasons: jsonb('failure_reasons')
      .$type<FailureReasons>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    crashed: boolean().default(false).notNull(),
    ipfs: jsonb().$type<CollectPassIpfs>().notNull(),
  },
  (table) => [index('collect_pass_ended_at_index').on(table.endedAt)],
)

/**
 * A signed-in wallet. The primary key is the lower-case wallet address, so an account is the wallet and
 * nothing else (no email, no password). See `billing/sign-in.ts`.
 */
export const account = pgTable('account', {
  walletAddress: text('wallet_address').primaryKey().notNull(),
  createdAt: timestamp('created_at', { precision: 3, withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  /** When the balance last went to zero or below and has stayed there. Null while the balance is positive. */
  graceStartedAt: timestamp('grace_started_at', { precision: 3, withTimezone: true, mode: 'date' }),
})

/**
 * One row per signed-in browser. Only the SHA-256 of the session token is stored, so a copy of this
 * table cannot be replayed as a cookie.
 */
export const accountSession = pgTable(
  'account_session',
  {
    tokenHash: text('token_hash').primaryKey().notNull(),
    walletAddress: text('wallet_address')
      .notNull()
      .references(() => account.walletAddress, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { precision: 3, withTimezone: true, mode: 'date' }).notNull(),
    createdAt: timestamp('created_at', { precision: 3, withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [index('account_session_wallet_address_index').on(table.walletAddress)],
)

/**
 * A one-time sign-in nonce. Consuming it is a single DELETE that returns the row, so a signed message
 * can be accepted once even when two requests race.
 */
export const signInNonce = pgTable(
  'sign_in_nonce',
  {
    nonce: text().primaryKey().notNull(),
    expiresAt: timestamp('expires_at', { precision: 3, withTimezone: true, mode: 'date' }).notNull(),
  },
  (table) => [index('sign_in_nonce_expires_at_index').on(table.expiresAt)],
)

/**
 * Append-only credit ledger. Amounts are whole micro-dollars (1,000,000 is one dollar). Rows are only
 * inserted. A top-up carries its chain and transaction hash, and the unique pair means one payment
 * can credit an account once.
 */
export const creditLedger = pgTable(
  'credit_ledger',
  {
    id: bigint({ mode: 'number' }).generatedAlwaysAsIdentity().primaryKey(),
    walletAddress: text('wallet_address')
      .notNull()
      .references(() => account.walletAddress),
    amountMicroDollars: bigint('amount_micro_dollars', { mode: 'number' }).notNull(),
    kind: text().notNull(),
    chain: text(),
    transactionHash: text('transaction_hash'),
    createdAt: timestamp('created_at', { precision: 3, withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    unique('credit_ledger_chain_transaction_hash_key').on(table.chain, table.transactionHash),
    index('credit_ledger_wallet_address_index').on(table.walletAddress),
  ],
)

/**
 * A stored item picture: the sanitized bytes of one token's picture, kept in the image store under `sha256`.
 * `token_number` is the decimal text of the token number, so every uint256 fits. `reason` is `hot` (requested
 * often; the least recently requested go first when hot storage is full) or `pinned` (the contract is pinned;
 * never evicted). `contract` is lowercase.
 */
export const itemImage = pgTable(
  'item_image',
  {
    chainId: integer('chain_id').notNull(),
    contract: text().notNull(),
    tokenNumber: text('token_number').notNull(),
    sha256: text().notNull(),
    byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
    contentType: text('content_type').notNull(),
    storedAt: timestamp('stored_at', { precision: 3, withTimezone: true, mode: 'date' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    lastRequestedAt: timestamp('last_requested_at', { precision: 3, withTimezone: true, mode: 'date' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    reason: text().$type<'hot' | 'pinned'>().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.chainId, table.contract, table.tokenNumber] }),
    index('item_image_sha256_index').on(table.sha256),
    index('item_image_eviction_index').on(table.reason, table.lastRequestedAt),
  ],
)

/**
 * One paid authorisation, from verification until its credit is written. `status` moves from `pending`
 * (recorded before settlement, not known to have settled) to `settled` (the transaction hash is stored) to
 * `credited` (the ledger row is written in the same transaction). `expired` marks an authorisation the chain
 * never used. The unique key is the authorisation itself, so one payment is recorded once.
 */
export const pendingCredit = pgTable(
  'pending_credit',
  {
    id: bigint({ mode: 'number' }).generatedAlwaysAsIdentity().primaryKey(),
    chain: text().notNull(),
    asset: text().notNull(),
    payer: text().notNull(),
    nonce: text().notNull(),
    walletAddress: text('wallet_address')
      .notNull()
      .references(() => account.walletAddress),
    amountMicroDollars: bigint('amount_micro_dollars', { mode: 'number' }).notNull(),
    status: text().notNull(),
    transactionHash: text('transaction_hash'),
    createdAt: timestamp('created_at', { precision: 3, withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { precision: 3, withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [unique('pending_credit_authorization_key').on(table.chain, table.asset, table.payer, table.nonce)],
)

/** Daily usage per account, written by the daily charge job (a later phase). */
export const usageDaily = pgTable(
  'usage_daily',
  {
    walletAddress: text('wallet_address')
      .notNull()
      .references(() => account.walletAddress),
    day: text().notNull(),
    contractsPinned: integer('contracts_pinned').default(0).notNull(),
    itemsStored: bigint('items_stored', { mode: 'number' }).default(0).notNull(),
    bytesStored: bigint('bytes_stored', { mode: 'number' }).default(0).notNull(),
    amountChargedMicroDollars: bigint('amount_charged_micro_dollars', { mode: 'number' }).default(0).notNull(),
  },
  (table) => [primaryKey({ columns: [table.walletAddress, table.day] })],
)

/**
 * One pinned contract's charge for one UTC day. The key is the account, the contract and the day, so a contract is
 * charged at most once a day, whether its first day was charged when it was pinned or by the daily run.
 */
export const pinDailyCharge = pgTable(
  'pin_daily_charge',
  {
    walletAddress: text('wallet_address')
      .notNull()
      .references(() => account.walletAddress),
    chainId: integer('chain_id').notNull(),
    contract: text().notNull(),
    day: text().notNull(),
    amountChargedMicroDollars: bigint('amount_charged_micro_dollars', { mode: 'number' }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.walletAddress, table.chainId, table.contract, table.day] })],
)

/**
 * A contract whose items are stored on their first request and never evicted. `owner_id` is empty until billing
 * has accounts to name; it has no foreign key yet.
 */
export const itemPinnedContract = pgTable(
  'item_pinned_contract',
  {
    chainId: integer('chain_id').notNull(),
    contract: text().notNull(),
    pinnedAt: timestamp('pinned_at', { precision: 3, withTimezone: true, mode: 'date' })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
    ownerId: text('owner_id'),
    note: text(),
    /** The item standard detected when an account pinned the contract (`erc721`, ...). Null for owner pins. */
    standard: text(),
    /** The contract's name() when it was pinned: trimmed, at most 128 characters. Null when it has none, or for a pin made before this column. */
    name: text(),
    /** True when `ITEM_FOLLOWED_CONTRACTS` made this pin. Reconcile removes only these; a manual pin clears it. */
    fromConfiguration: boolean('from_configuration').default(false).notNull(),
  },
  (table) => [primaryKey({ columns: [table.chainId, table.contract] })],
)

/**
 * How far prewarming has read a followed contract's token list. `cursor` is the next index into the list, so a pass
 * that runs out of budget resumes there. The list itself is chosen again each pass.
 */
export const itemFollowProgress = pgTable(
  'item_follow_progress',
  {
    chainId: integer('chain_id').notNull(),
    contract: text().notNull(),
    cursor: text().default('0').notNull(),
  },
  (table) => [primaryKey({ columns: [table.chainId, table.contract] })],
)

/**
 * How far each chain's item invalidation has read its event logs. A chain with no row starts at the head on its
 * first pass, so no history is scanned.
 */
export const itemEventProgress = pgTable('item_event_progress', {
  chainId: integer('chain_id').primaryKey().notNull(),
  lastCheckedBlock: bigint('last_checked_block', { mode: 'number' }).notNull(),
})
