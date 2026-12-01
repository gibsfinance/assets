/**
 * @module ipfs/publish-lock-postgres
 * The Postgres form of {@link PublishingLockProvider}. Each run opens one connection of its own, asks
 * for the session-level advisory lock on it, and releases the lock on that same connection.
 *
 * A pool would hand back a different connection for the release, and a session lock held on one
 * connection cannot be released from another. So the connection is taken from the pool for the whole
 * run and returned only after the unlock. When the unlock fails, the connection is destroyed instead,
 * which ends the session and frees the lock.
 */
import { PUBLISHING_LOCK_KEY, type PublishingLockProvider, type PublishingLockSession } from './publish-lock'

/** The slice of a pooled `pg` client the lock needs. */
export type PublishingLockClient = {
  query(text: string, values: unknown[]): Promise<{ rows: Record<string, unknown>[] }>
  /** `pg`'s signature: a truthy argument destroys the connection instead of pooling it. */
  release(destroy?: boolean): void
}

/** Hands out a dedicated connection. A `pg` pool satisfies it. */
export type PublishingLockConnection = {
  connect(): Promise<PublishingLockClient>
}

/**
 * Releases the lock on the connection it was taken on.
 *
 * @returns True when the unlock query ran, false when it failed. A failed unlock means the connection
 *   must be destroyed, not pooled.
 */
const unlockOn = async (client: PublishingLockClient): Promise<boolean> =>
  client.query('SELECT pg_advisory_unlock($1::bigint)', [PUBLISHING_LOCK_KEY.toString()]).then(
    () => true,
    () => false,
  )

/**
 * Builds a lock provider over a connection source. Pass the database pool in production and a fake in
 * tests.
 *
 * @param connection Hands out a dedicated connection for each run.
 * @returns A provider whose sessions take and release the publishing lock on one connection each.
 */
export function createPostgresPublishingLockProvider(connection: PublishingLockConnection): PublishingLockProvider {
  return {
    open: async (): Promise<PublishingLockSession> => {
      const client = await connection.connect()
      // Set before the request, not after it: if the reply is lost, the lock may still be granted,
      // and the end must unlock it. Unlocking a lock this session does not hold is harmless.
      let askedForLock = false
      return {
        tryAcquire: async () => {
          askedForLock = true
          const result = await client.query('SELECT pg_try_advisory_lock($1::bigint) AS acquired', [
            PUBLISHING_LOCK_KEY.toString(),
          ])
          return result.rows[0]?.acquired === true
        },
        end: async () => {
          const unlocked = askedForLock ? await unlockOn(client) : true
          client.release(!unlocked)
        },
      }
    },
  }
}
