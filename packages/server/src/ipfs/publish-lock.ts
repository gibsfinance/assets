/**
 * @module ipfs/publish-lock
 * One IPFS publishing run at a time. Every run that changes anything (`publish-lists`,
 * `publish-images`, `unpin-orphans` without a dry run, and the pass after each collection) holds one
 * Postgres session-level advisory lock for its whole length. A second run finds the lock taken and
 * stops; it never waits.
 *
 * The lock belongs to a session, not to a pool. {@link PublishingLockProvider} opens one dedicated
 * session for each run, so the lock and its release always reach the same connection. A process that
 * dies releases the lock, because its session ends with it.
 *
 * The lock key is `PUBLISHING_LOCK_KEY`: the first eight bytes of the SHA-256 of the text
 * `gib:ipfs-publish`, read as a big-endian integer with the top bit cleared, so it fits Postgres's
 * signed bigint. Do not change it, or an old run and a new run would not see each other's lock.
 * Derived with: `sha256('gib:ipfs-publish')`, first 8 bytes, `& 0x7fffffffffffffff`.
 */

/** The advisory lock key every IPFS publishing run shares. See the module comment for its derivation. */
export const PUBLISHING_LOCK_KEY = 4_781_961_273_708_451_737n

/** One dedicated session that may hold the publishing lock. */
export type PublishingLockSession = {
  /** Asks for the lock without waiting. Resolves true when this session now holds it. */
  tryAcquire(): Promise<boolean>
  /** Releases the lock if this session holds it, then ends the session. Never throws. */
  end(): Promise<void>
}

/** Opens a dedicated session for one run. Each call gets its own connection. */
export type PublishingLockProvider = {
  open(): Promise<PublishingLockSession>
}

/** The outcome of {@link withPublishingLock}: the work ran, or another run held the lock. */
export type PublishingLockOutcome<Result> = { acquired: true; result: Result } | { acquired: false }

/**
 * Runs `work` while holding the publishing lock, and releases the lock and the session afterwards,
 * even when `work` throws. When another run holds the lock, `work` does not run.
 *
 * @param provider Opens the session that asks for the lock. Tests pass a fake.
 * @param work The publishing run to protect.
 * @returns Whether the lock was taken, with the result of `work` when it was.
 * @throws Any error from opening the session, asking for the lock, or from `work`.
 */
export async function withPublishingLock<Result>(
  provider: PublishingLockProvider,
  work: () => Promise<Result>,
): Promise<PublishingLockOutcome<Result>> {
  const session = await provider.open()
  try {
    const acquired = await session.tryAcquire()
    if (!acquired) return { acquired: false }
    return { acquired: true, result: await work() }
  } finally {
    await session.end()
  }
}
