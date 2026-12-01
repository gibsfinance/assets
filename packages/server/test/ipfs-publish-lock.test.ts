import './image-store-directory'
import { test } from 'node:test'
import assert from 'node:assert'
import { withPublishingLock } from '../src/ipfs/publish-lock'
import { publishingLock } from '../src/bin/ipfs-publishers'
import { isDbAvailable } from './db-available'

/**
 * The publishing lock against a real database, through the production wiring in `bin/ipfs-publishers`.
 * Each nested run takes its own connection from the pool, so the inner run is a second session, the
 * same as a manual command racing a collection pass.
 */

const skip = !(await isDbAvailable()) && 'no database connection'

test('a second run is refused while the first holds the publishing lock', { skip }, async () => {
  const outer = await withPublishingLock(publishingLock, async () => {
    const inner = await withPublishingLock(publishingLock, async () => 'inner ran')
    assert.deepStrictEqual(inner, { acquired: false })
    return 'outer ran'
  })
  assert.deepStrictEqual(outer, { acquired: true, result: 'outer ran' })
})

test('the lock is free again after a run that succeeded', { skip }, async () => {
  const after = await withPublishingLock(publishingLock, async () => 'after release')
  assert.deepStrictEqual(after, { acquired: true, result: 'after release' })
})

test('the lock is released when the run that held it throws', { skip }, async () => {
  await assert.rejects(
    withPublishingLock(publishingLock, async () => {
      throw new Error('pin failed')
    }),
    /pin failed/,
  )
  const after = await withPublishingLock(publishingLock, async () => 'after failure')
  assert.deepStrictEqual(after, { acquired: true, result: 'after failure' })
})
