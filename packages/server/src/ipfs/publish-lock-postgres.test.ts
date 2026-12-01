import { describe, expect, it } from 'vitest'
import { createPostgresPublishingLockProvider, type PublishingLockClient } from './publish-lock-postgres'
import { PUBLISHING_LOCK_KEY } from './publish-lock'

/**
 * A stand-in for one pooled connection. It answers the lock queries by their text, records every
 * query and every release, and fails the queries a test asks it to fail.
 */
const fakeConnection = (options: { acquired?: boolean; failLock?: boolean; failUnlock?: boolean }) => {
  const queries: { text: string; values: unknown[] }[] = []
  const releases: (boolean | undefined)[] = []
  const client: PublishingLockClient = {
    query: async (text, values) => {
      queries.push({ text, values })
      if (text.includes('pg_try_advisory_lock')) {
        if (options.failLock) throw new Error('connection reset')
        return { rows: [{ acquired: options.acquired === true }] }
      }
      if (options.failUnlock) throw new Error('connection reset')
      return { rows: [{ pg_advisory_unlock: true }] }
    },
    release: (destroy) => {
      releases.push(destroy)
    },
  }
  return { connection: { connect: async () => client }, queries, releases }
}

const keyValues = [PUBLISHING_LOCK_KEY.toString()]

describe('createPostgresPublishingLockProvider', () => {
  it('takes the lock on its connection, and unlocks and returns that connection when it ends', async () => {
    const { connection, queries, releases } = fakeConnection({ acquired: true })
    const session = await createPostgresPublishingLockProvider(connection).open()
    expect(await session.tryAcquire()).toBe(true)
    await session.end()
    expect(queries).toEqual([
      { text: 'SELECT pg_try_advisory_lock($1::bigint) AS acquired', values: keyValues },
      { text: 'SELECT pg_advisory_unlock($1::bigint)', values: keyValues },
    ])
    expect(releases).toEqual([false])
  })

  it('reports a refusal as false and still unlocks before returning the connection', async () => {
    const { connection, queries, releases } = fakeConnection({ acquired: false })
    const session = await createPostgresPublishingLockProvider(connection).open()
    expect(await session.tryAcquire()).toBe(false)
    await session.end()
    expect(queries).toHaveLength(2)
    expect(releases).toEqual([false])
  })

  it('sends no unlock when the lock was never asked for', async () => {
    const { connection, queries, releases } = fakeConnection({})
    const session = await createPostgresPublishingLockProvider(connection).open()
    await session.end()
    expect(queries).toEqual([])
    expect(releases).toEqual([false])
  })

  it('unlocks when the lock request itself fails, in case the lock was granted', async () => {
    const { connection, queries, releases } = fakeConnection({ failLock: true })
    const session = await createPostgresPublishingLockProvider(connection).open()
    await expect(session.tryAcquire()).rejects.toThrow('connection reset')
    await session.end()
    expect(queries.map((query) => query.text)).toContain('SELECT pg_advisory_unlock($1::bigint)')
    expect(releases).toEqual([false])
  })

  it('destroys the connection when the unlock fails, so the session ends and frees the lock', async () => {
    const { connection, releases } = fakeConnection({ acquired: true, failUnlock: true })
    const session = await createPostgresPublishingLockProvider(connection).open()
    expect(await session.tryAcquire()).toBe(true)
    await session.end()
    expect(releases).toEqual([true])
  })
})
