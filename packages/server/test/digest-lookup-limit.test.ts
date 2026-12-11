import { test } from 'node:test'
import assert from 'assert'
import { createHash } from 'crypto'
import { inArray } from 'drizzle-orm'
import * as db from '../src/db'
import { getDrizzle } from '../src/db/drizzle'
import * as s from '../src/db/schema'
import { createPublishRepository } from '../src/ipfs/publish-repository'
import { lookupPublishedImageCids } from '../src/ipfs/published-image-cids'
import { IMAGE_KIND } from '../src/ipfs/published-kinds'
import { isDbAvailable } from './db-available'

/** More than Postgres's 65,535 bound parameters, so one parameter per digest cannot be sent. */
const DIGEST_COUNT = 70_000

const digestFor = (label: string) => createHash('sha256').update(`digest-lookup-limit-test:${label}`).digest('hex')

/**
 * Digest lookups must answer for a list of any length, not only a short one.
 *
 * `listImageAttribution` and `lookupPublishedImageCids` once bound one parameter per digest with `inArray`,
 * and production (80,000+ digests) failed. They now bind the digests as one array parameter. This runs
 * both against the real database with 70,000 digests, of which three are real rows placed at the start,
 * the middle and the end of the list, so a query that dropped any of them would fail the assertions.
 */
test(
  'digest lookups answer correctly for 70,000 digests',
  { skip: !(await isDbAvailable()) && 'no database connection' },
  async (t) => {
    const drizzle = getDrizzle()
    const providerIds: string[] = []
    const networkIds: string[] = []
    const tokenIds: string[] = []
    const listIds: string[] = []
    const imageHashes: string[] = []
    const cids: string[] = []

    t.after(async () => {
      await drizzle.transaction(async (tx) => {
        if (cids.length) await tx.delete(s.ipfsPublished).where(inArray(s.ipfsPublished.cid, cids))
        if (listIds.length) await tx.delete(s.listToken).where(inArray(s.listToken.listId, listIds))
        if (listIds.length) await tx.delete(s.list).where(inArray(s.list.listId, listIds))
        if (tokenIds.length) await tx.delete(s.token).where(inArray(s.token.tokenId, tokenIds))
        if (networkIds.length) await tx.delete(s.network).where(inArray(s.network.networkId, networkIds))
        if (providerIds.length) await tx.delete(s.provider).where(inArray(s.provider.providerId, providerIds))
        if (imageHashes.length) await tx.delete(s.image).where(inArray(s.image.imageHash, imageHashes))
      })
    })

    const [provider] = await db.insertProvider({
      key: 'digest-lookup-limit-test-provider',
      name: 'Digest Lookup Limit Test Provider',
    })
    providerIds.push(provider.providerId)

    const network = await db.insertNetworkFromChainId('eip155-424243', 'evm')
    networkIds.push(network.networkId)

    const [list] = await db.insertList({ providerId: provider.providerId, key: 'digest-lookup-limit-test-list' })
    listIds.push(list.listId)

    /** An image row with a digest and no bytes, as an exported row looks. */
    const insertImageRow = async (label: string, sha256: string) => {
      const imageHash = `digest-lookup-limit-test-image-${label}`
      imageHashes.push(imageHash)
      await drizzle.insert(s.image).values({
        imageHash,
        contentSha256: sha256,
        byteSize: 1,
        uri: `https://example.com/digest-lookup-limit-${label}.png`,
        ext: 'png',
        mode: 'raster',
      })
      return imageHash
    }

    const linkedSha = digestFor('linked')
    const unlinkedSha = digestFor('unlinked')
    const listKindSha = digestFor('list-kind')

    // The linked image sits on a list token, so the attribution names its provider.
    const linkedImageHash = await insertImageRow('linked', linkedSha)
    const token = await db.insertToken({
      networkId: network.networkId,
      providedId: '0x00000000000000000000000000000000000000d1',
      name: 'Digest Lookup Limit Token',
      symbol: 'DLT',
      decimals: 18,
    })
    tokenIds.push(token.tokenId)
    await db.insertListToken({
      listId: list.listId,
      tokenId: token.tokenId,
      imageHash: linkedImageHash,
      listTokenOrderId: 0,
    })

    // Image with no list token: still attributed, with no provider.
    await insertImageRow('unlinked', unlinkedSha)

    const imageCid = 'bafkdigestlimitimage'
    const unlinkedCid = 'bafkdigestlimitunlinked'
    const listCid = 'bafkdigestlimitlist'
    cids.push(imageCid, unlinkedCid, listCid)
    await drizzle.insert(s.ipfsPublished).values([
      { cid: imageCid, sha256: linkedSha, kind: IMAGE_KIND, byteSize: 1, contentType: 'image/png' },
      { cid: unlinkedCid, sha256: unlinkedSha, kind: IMAGE_KIND, byteSize: 1, contentType: 'image/png' },
      // A list snapshot, not an image: the image lookup must not return it.
      { cid: listCid, sha256: listKindSha, kind: 'list', byteSize: 1, contentType: null },
    ])

    const sha256s = Array.from({ length: DIGEST_COUNT }, (_, index) => digestFor(`filler:${index}`))
    sha256s[0] = linkedSha
    sha256s[Math.floor(DIGEST_COUNT / 2)] = unlinkedSha
    sha256s[DIGEST_COUNT - 1] = listKindSha

    const repository = createPublishRepository({ database: drizzle })
    const attribution = await repository.listImageAttribution(sha256s)
    assert.deepStrictEqual(
      attribution.map((image) => image.uri).sort(),
      ['https://example.com/digest-lookup-limit-linked.png', 'https://example.com/digest-lookup-limit-unlinked.png'],
      'expected one attribution per stored image, and none for digests without an image row',
    )
    const linked = attribution.find((image) => image.uri?.endsWith('-linked.png'))
    assert.strictEqual(linked?.providerKey, provider.key)

    const cidsByDigest = await lookupPublishedImageCids(sha256s, { database: drizzle })
    assert.strictEqual(cidsByDigest.size, 2)
    assert.strictEqual(cidsByDigest.get(linkedSha), imageCid)
    assert.strictEqual(cidsByDigest.get(unlinkedSha), unlinkedCid)
    assert.strictEqual(cidsByDigest.has(listKindSha), false, 'a list snapshot is not an image')
  },
)
