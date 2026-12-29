import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { and, eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DrizzleDB } from '../db/drizzle'
import * as schema from '../db/schema'
import type { ContractReader } from './chain-reader'
import { reconcileFollowedContracts, type FollowDependencies } from './follow'
import { drizzleFollowStorage } from './follow-storage'
import type { ItemStandard } from './standards'

/**
 * The follow rules' storage and reconcile against a real Postgres database. Skipped unless
 * `ITEM_FOLLOW_TEST_DATABASE_URL` names an empty database, so the ordinary test run needs no Docker. Run it on its own
 * fresh database:
 *
 *   docker run -d --rm --name gib-follow-pg -e POSTGRES_PASSWORD=test -p 54337:5432 postgres:16
 *   ITEM_FOLLOW_TEST_DATABASE_URL=postgres://postgres:test@localhost:54337/<fresh database> \
 *     yarn workspace server run vitest run src/item-image/follow-storage.database.test.ts
 */

const databaseUrl = process.env.ITEM_FOLLOW_TEST_DATABASE_URL
const here = path.dirname(fileURLToPath(import.meta.url))
const migrationsFolder = path.join(here, '..', '..', 'drizzle')
const CHAIN = 1
const A = `0x${'a'.repeat(40)}`
const B = `0x${'b'.repeat(40)}`
const C = `0x${'c'.repeat(40)}`
const ACCOUNT = '0x00000000000000000000000000000000000000a1'

describe.skipIf(!databaseUrl)('follow reconcile on Postgres', () => {
  let db: DrizzleDB
  let close: () => Promise<void>

  beforeAll(async () => {
    const handle = drizzle({ connection: { connectionString: databaseUrl as string }, schema, casing: 'snake_case' })
    await migrate(handle, { migrationsFolder })
    db = handle as unknown as DrizzleDB
    close = () => handle.$client.end()
  })

  afterAll(async () => {
    await close()
  })

  beforeEach(async () => {
    await db.delete(schema.itemPinnedContract)
    await db.delete(schema.itemFollowProgress)
  })

  /** The rules' dependencies over the database. Unpinning forgets the cursor and deletes the pin, as the item store does. */
  function dependenciesFor(detect = vi.fn(async () => 'erc721' as ItemStandard)): FollowDependencies {
    const storage = drizzleFollowStorage(db)
    const reader: ContractReader = async () => ({ ok: false, reason: 'reverted' })
    return {
      storage,
      readerFor: async () => reader,
      detect,
      unpin: async (target) => {
        await storage.forgetCursor(target)
        const removed = await db
          .delete(schema.itemPinnedContract)
          .where(
            and(
              eq(schema.itemPinnedContract.chainId, target.chainId),
              eq(schema.itemPinnedContract.contract, target.contract),
            ),
          )
          .returning({ contract: schema.itemPinnedContract.contract })
        return removed.length
      },
      answer: async () => ({ kind: 'unavailable' }),
      offer: async () => undefined,
      log: () => undefined,
    }
  }

  const pinRow = async (contract: string) =>
    db
      .select()
      .from(schema.itemPinnedContract)
      .where(and(eq(schema.itemPinnedContract.chainId, CHAIN), eq(schema.itemPinnedContract.contract, contract)))

  it('pins a configured contract with its detected standard, then leaves it alone on the next pass', async () => {
    const detect = vi.fn(async () => 'erc721' as ItemStandard)
    const dependencies = dependenciesFor(detect)
    expect(await reconcileFollowedContracts([{ chainId: CHAIN, contract: A }], dependencies)).toEqual({
      added: 1,
      removed: 0,
    })
    expect(await pinRow(A)).toMatchObject([{ fromConfiguration: true, standard: 'erc721' }])
    expect(await reconcileFollowedContracts([{ chainId: CHAIN, contract: A }], dependencies)).toEqual({
      added: 0,
      removed: 0,
    })
    expect(detect).toHaveBeenCalledTimes(1)
  })

  it('leaves an account pin alone and never detects its standard', async () => {
    await db
      .insert(schema.itemPinnedContract)
      .values({ chainId: CHAIN, contract: B, ownerId: ACCOUNT, standard: 'erc721', fromConfiguration: false })
    const detect = vi.fn(async () => 'erc721' as ItemStandard)
    expect(await reconcileFollowedContracts([{ chainId: CHAIN, contract: B }], dependenciesFor(detect))).toEqual({
      added: 0,
      removed: 0,
    })
    expect(detect).not.toHaveBeenCalled()
    expect(await pinRow(B)).toMatchObject([{ fromConfiguration: false, ownerId: ACCOUNT }])
  })

  it('removes only the configuration pin that is no longer configured, and forgets its cursor', async () => {
    const dependencies = dependenciesFor()
    await reconcileFollowedContracts([{ chainId: CHAIN, contract: A }], dependencies)
    await db
      .insert(schema.itemPinnedContract)
      .values({ chainId: CHAIN, contract: C, ownerId: ACCOUNT, standard: 'erc721', fromConfiguration: false })
    await drizzleFollowStorage(db).writeCursor({ chainId: CHAIN, contract: A }, 7n)
    expect(await reconcileFollowedContracts([], dependencies)).toEqual({ added: 0, removed: 1 })
    expect(await pinRow(A)).toEqual([])
    expect(await pinRow(C)).toHaveLength(1)
    expect(await drizzleFollowStorage(db).readCursor({ chainId: CHAIN, contract: A })).toBe(0n)
  })

  it('keeps a prewarm cursor across writes, and answers zero for a contract never walked', async () => {
    const storage = drizzleFollowStorage(db)
    const target = { chainId: CHAIN, contract: A }
    expect(await storage.readCursor(target)).toBe(0n)
    await storage.writeCursor(target, 3n)
    await storage.writeCursor(target, 12n)
    expect(await storage.readCursor(target)).toBe(12n)
    expect(await storage.isItemStored(target, 1n)).toBe(false)
  })
})
