/**
 * Publishing lock stand-ins for tests that must not touch a database. A free lock is one any run can
 * take; a held lock is one another run already holds, so every run is refused.
 */
import type { PublishingLockProvider, PublishingLockSession } from '../publish-lock'

/** A session that takes the lock every time it is asked. */
export const freePublishingLockSession: PublishingLockSession = {
  tryAcquire: async () => true,
  end: async () => undefined,
}

/** A session that finds the lock already held, so it is refused. */
export const heldPublishingLockSession: PublishingLockSession = {
  tryAcquire: async () => false,
  end: async () => undefined,
}

/** A provider whose every run may take the lock. */
export const freePublishingLock: PublishingLockProvider = {
  open: async () => freePublishingLockSession,
}

/** A provider whose every run finds the lock held. */
export const heldPublishingLock: PublishingLockProvider = {
  open: async () => heldPublishingLockSession,
}
