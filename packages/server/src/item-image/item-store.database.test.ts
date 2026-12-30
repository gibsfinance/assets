import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createPostgresBillingStore } from '../billing/postgres-store'
import type { DrizzleDB } from '../db/drizzle'
import * as schema from '../db/schema'
import { createMemoryBlobStore } from '../image-store/__testing__/memory-store'
import { createItemStore, type ItemStoreSettings } from './item-store'

/**
 * Offers to an owned pin against a real Postgres database. Skipped unless `BILLING_TEST_DATABASE_URL` names an empty
 * database (the same setting as the pin tests), so the ordinary test run needs no Docker. Run it on its own fresh
 * database:
 *
 *   docker run -d --rm --name gib-race-pg -e POSTGRES_PASSWORD=test -p 54336:5432 postgres:16
 *   BILLING_TEST_DATABASE_URL=postgres://postgres:test@localhost:54336/<fresh database> \
 *     yarn workspace server run vitest run src/item-image/item-store.database.test.ts
 */

const databaseUrl = process.env.BILLING_TEST_DATABASE_URL
const here = path.dirname(fileURLToPath(import.meta.url))
const migrationsFolder = path.join(here, '..', '..', 'drizzle')
const OWNER = '0x00000000000000000000000000000000000000a1'
const CHAIN_ID = 84532
const CONTRACT = '0x00000000000000000000000000000000000000d5'
const LOCKED_CONTRACT = '0x00000000000000000000000000000000000000d6'
const SLOT_ITEM_CAP = 3
const PICTURE = { mediaType: 'image/png', bytes: Buffer.from('89504e470d0a1a0a', 'hex') }
const SETTINGS: ItemStoreSettings = {
  hotRequestThreshold: 1,
  hotWindowMs: 60_000,
  hotMaxItems: 100,
  hotMaxBytes: 1_000_000,
  pinnedMaxItems: 100,
  slotItemCap: SLOT_ITEM_CAP,
  slotByteCap: 1_000_000,
  touchIntervalMs: 0,
}

describe.skipIf(!databaseUrl)('item offers to an owned pin on Postgres', () => {
  let db: DrizzleDB
  let close: () => Promise<void>

  beforeAll(async () => {
    const handle = drizzle({ connection: { connectionString: databaseUrl as string }, schema, casing: 'snake_case' })
    await migrate(handle, { migrationsFolder })
    db = handle as unknown as DrizzleDB
    await createPostgresBillingStore(db).ensureAccount(OWNER)
    await db.insert(schema.itemPinnedContract).values({ chainId: CHAIN_ID, contract: CONTRACT, ownerId: OWNER })
    close = () => handle.$client.end()
  })

  afterAll(async () => {
    await close?.()
  })

  it('stores exactly the slot cap when offers for different items run in parallel', async () => {
    const items = createItemStore({ database: db, store: createMemoryBlobStore(), now: Date.now, settings: SETTINGS })
    const offers = Array.from({ length: 12 }, (_, index) =>
      items.offer({ chainId: CHAIN_ID, address: CONTRACT, tokenNumber: BigInt(index + 1) }, PICTURE),
    )
    await Promise.all(offers)
    const rows = await db
      .select({ reason: schema.itemImage.reason })
      .from(schema.itemImage)
      .where(eq(schema.itemImage.contract, CONTRACT))
    expect(rows).toEqual(Array.from({ length: SLOT_ITEM_CAP }, () => ({ reason: 'pinned' })))
  })

  it('gives up on a pinned write that waits past the lock timeout, and stores nothing', async () => {
    await db.insert(schema.itemPinnedContract).values({ chainId: CHAIN_ID, contract: LOCKED_CONTRACT, ownerId: OWNER })
    const items = createItemStore({ database: db, store: createMemoryBlobStore(), now: Date.now, settings: SETTINGS })
    // Another transaction holds the pin row, so the pinned write waits on it until the lock timeout.
    await db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from item_pinned_contract where contract = ${LOCKED_CONTRACT} for update`)
      await items.offer({ chainId: CHAIN_ID, address: LOCKED_CONTRACT, tokenNumber: 1n }, PICTURE)
    })
    const rows = await db.select().from(schema.itemImage).where(eq(schema.itemImage.contract, LOCKED_CONTRACT))
    expect(rows).toEqual([])
  })
})
