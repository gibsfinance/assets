import './image-store-directory'
import { test } from 'node:test'
import assert from 'assert'
import { inArray } from 'drizzle-orm'
import { getDrizzle } from '../src/db/drizzle'
import * as s from '../src/db/schema'
import { listIpfsEligibleImages } from '../src/db/ipfs-eligible-images'
import { hashBytes } from '../src/image-store'
import { isDbAvailable } from './db-available'

/**
 * The publishable-raster query against a real database. Rows are inserted with a prefix that no
 * other test uses, and removed afterwards; the assertions look only at those rows, so the test
 * does not depend on what else the database holds.
 */

const skip = !(await isDbAvailable()) && 'no database connection'
const SOURCE = 'https://example.com/ipfs-eligible-images-test'
const PREFIX = 'ipfs-eligible-test'

const fixture = (name: string) => Buffer.from(`${PREFIX} ${name}`)

const rows = [
  // Eligible: a raster with bytes in the store.
  { name: 'png-one', ext: '.png', bytes: fixture('png-one') },
  // Eligible and shares its file with png-one: must appear once.
  { name: 'png-one-again', ext: '.png', bytes: fixture('png-one') },
  { name: 'jpeg', ext: '.jpeg', bytes: fixture('jpeg') },
  // Not eligible: a vector, in both spellings the server knows.
  { name: 'svg', ext: '.svg', bytes: fixture('svg') },
  { name: 'svg-legacy', ext: '.svg+xml', bytes: fixture('svg-legacy') },
  // Not eligible: a raster format the store refuses to keep.
  { name: 'bmp', ext: '.bmp', bytes: fixture('bmp') },
]

test(
  'listIpfsEligibleImages returns each publishable file once, in sha256 order, and no vectors',
  { skip },
  async (t) => {
    const drizzle = getDrizzle()
    const hashes = rows.map((row) => `${PREFIX}-${row.name}`)
    t.after(async () => {
      await drizzle.delete(s.image).where(inArray(s.image.imageHash, hashes))
    })
    await drizzle.insert(s.image).values(
      rows.map((row, index) => ({
        imageHash: hashes[index],
        content: null,
        contentSha256: hashBytes(row.bytes),
        byteSize: row.bytes.length,
        uri: `${SOURCE}/${row.name}${row.ext.replace('+', '-')}`,
        ext: row.ext,
        mode: 'save',
      })),
    )
    // A link-only row (no file) and a row whose file is empty must never appear.
    const linkHash = `${PREFIX}-link-only`
    const emptyHash = `${PREFIX}-empty`
    t.after(async () => {
      await drizzle.delete(s.image).where(inArray(s.image.imageHash, [linkHash, emptyHash]))
    })
    await drizzle.insert(s.image).values([
      {
        imageHash: linkHash,
        content: null,
        contentSha256: null,
        byteSize: null,
        uri: `${SOURCE}/link.png`,
        ext: '.png',
        mode: 'link',
      },
      {
        imageHash: emptyHash,
        content: null,
        contentSha256: hashBytes(Buffer.alloc(0)),
        byteSize: 0,
        uri: `${SOURCE}/empty.png`,
        ext: '.png',
        mode: 'save',
      },
    ])

    const ours = new Set([hashBytes(fixture('png-one')), hashBytes(fixture('jpeg'))])
    const seen: { sha256: string; ext: string; contentType: string }[] = []
    let after: string | null = null
    // Walk every page with a small size so the cursor is exercised across the whole table.
    for (;;) {
      const page = await listIpfsEligibleImages({ after, pageSize: 3 })
      seen.push(...page.images)
      if (page.nextCursor === null) break
      after = page.nextCursor
    }

    const shas = seen.map((image) => image.sha256)
    assert.strictEqual(new Set(shas).size, shas.length, 'no file appears twice')
    assert.deepStrictEqual([...shas].sort(), shas, 'pages come back in sha256 order')
    for (const sha of ours) assert.ok(shas.includes(sha), `${sha} is eligible and must be listed`)
    const svgSha = hashBytes(fixture('svg'))
    const svgLegacySha = hashBytes(fixture('svg-legacy'))
    const bmpSha = hashBytes(fixture('bmp'))
    for (const excluded of [svgSha, svgLegacySha, bmpSha, hashBytes(Buffer.alloc(0))]) {
      assert.ok(!shas.includes(excluded), `${excluded} must not be listed`)
    }
    const png = seen.find((image) => image.sha256 === hashBytes(fixture('png-one')))
    assert.deepStrictEqual(png && { ext: png.ext, contentType: png.contentType }, {
      ext: '.png',
      contentType: 'image/png',
    })
  },
)
