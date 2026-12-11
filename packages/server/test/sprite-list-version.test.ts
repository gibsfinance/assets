import { test } from 'node:test'
import assert from 'assert'
import supertest from 'supertest'
import sharp from 'sharp'
import { and, eq, inArray } from 'drizzle-orm'
import { app } from '../src/server/app'
import * as db from '../src/db'
import { getDrizzle } from '../src/db/drizzle'
import * as s from '../src/db/schema'
import { isDbAvailable } from './db-available'

const LIST_KEY = 'sprite-list-version-test-list'
const TOKEN_COUNT = 6

/**
 * The sprite and the list route must describe the same version of a list that is versioned by membership.
 *
 * A list keeps one row per version. Pruning and retirement leave older versions with no list_token rows, so
 * a list can hold several published versions and only the newest has members. The sprite once picked an
 * arbitrary row (the first one the unordered query met), which could be an empty version, and described 0
 * tokens while `/list/:provider/:list` served the newest version's members.
 *
 * The empty versions are inserted first. An unordered `LIMIT 1` reads the table in physical order, which
 * for a freshly written row is insertion order, so the empty version is the one the old query picks.
 */
test(
  'sprite count equals the tokens the list route serves for a list with several versions',
  { skip: !(await isDbAvailable()) && 'no database connection' },
  async (t) => {
    const drizzle = getDrizzle()
    const providerIds: string[] = []
    const networkIds: string[] = []
    const tokenIds: string[] = []
    const listIds: string[] = []
    const imageHashes: string[] = []

    t.after(async () => {
      await drizzle.transaction(async (tx) => {
        if (listIds.length) await tx.delete(s.listToken).where(inArray(s.listToken.listId, listIds))
        if (listIds.length) await tx.delete(s.list).where(inArray(s.list.listId, listIds))
        if (tokenIds.length) await tx.delete(s.token).where(inArray(s.token.tokenId, tokenIds))
        if (networkIds.length) await tx.delete(s.network).where(inArray(s.network.networkId, networkIds))
        if (providerIds.length) await tx.delete(s.provider).where(inArray(s.provider.providerId, providerIds))
        if (imageHashes.length) {
          await tx.delete(s.link).where(inArray(s.link.imageHash, imageHashes))
          await tx.delete(s.image).where(inArray(s.image.imageHash, imageHashes))
        }
      })
    })

    // Random per-pixel noise: a flat colour compresses below insertImage's minimum-raster guard.
    const makeNoiseIcon = async (): Promise<Buffer> => {
      const noise = Buffer.alloc(64 * 64 * 4)
      for (let i = 0; i < noise.length; i++) noise[i] = Math.floor(Math.random() * 256)
      return sharp(noise, { raw: { width: 64, height: 64, channels: 4 } })
        .png()
        .toBuffer()
    }

    const [provider] = await db.insertProvider({
      key: 'sprite-list-version-test-provider',
      name: 'Sprite List Version Test Provider',
    })
    providerIds.push(provider.providerId)

    const network = await db.insertNetworkFromChainId('eip155-424242', 'evm')
    networkIds.push(network.networkId)

    // Empty versions first, the newest (with members) last. Each version is published (tokensCollectedAt set).
    const versionOf = async (major: number, minor: number) => {
      const [list] = await db.insertList({ providerId: provider.providerId, key: LIST_KEY, major, minor, patch: 0 })
      listIds.push(list.listId)
      await db.markListTokensCollected(list.listId)
      return list
    }
    const emptyOldest = await versionOf(1, 0)
    const emptyMiddle = await versionOf(1, 1)
    const newest = await versionOf(1, 2)

    const stored = await db.insertImage({
      providerKey: provider.key,
      originalUri: 'https://example.com/sprite-list-version-test.png',
      listId: newest.listId,
      image: await makeNoiseIcon(),
    })
    assert.ok(stored?.image.imageHash, 'expected an image row')
    imageHashes.push(stored.image.imageHash)

    const tokens: { tokenId: string }[] = []
    for (let i = 0; i < TOKEN_COUNT; i++) {
      const token = await db.insertToken({
        networkId: network.networkId,
        providedId: `0x${(i + 1).toString(16).padStart(40, '0')}`,
        name: `Sprite List Version Token ${i}`,
        symbol: `SLV${i}`,
        decimals: 18,
      })
      tokenIds.push(token.tokenId)
      tokens.push(token)
    }
    await db.insertListToken(
      tokens.map((token, listTokenOrderId) => ({
        listId: newest.listId,
        tokenId: token.tokenId,
        imageHash: stored.image.imageHash,
        listTokenOrderId,
      })),
    )

    // The shape the old sprite query relied on: an unordered first row of the list key. It must be an empty
    // version, or this test would not reproduce the bug.
    const [unorderedFirst] = await drizzle
      .select({ listId: s.list.listId })
      .from(s.list)
      .innerJoin(s.provider, eq(s.provider.providerId, s.list.providerId))
      .where(and(eq(s.provider.key, provider.key), eq(s.list.key, LIST_KEY)))
      .limit(1)
    assert.ok(
      [emptyOldest.listId, emptyMiddle.listId].includes(unorderedFirst!.listId),
      'the unordered first version should be an empty one, so the old sprite query would have picked it',
    )

    const listBody = (await supertest(app).get(`/list/${provider.key}/${LIST_KEY}`).expect(200)).body as {
      tokens: unknown[]
    }
    assert.strictEqual(listBody.tokens.length, TOKEN_COUNT, 'the list route should serve the newest version')

    const spriteBody = (await supertest(app).get(`/sprite/${provider.key}/${LIST_KEY}`).expect(200)).body as {
      count: number
    }
    assert.strictEqual(spriteBody.count, listBody.tokens.length)
  },
)
