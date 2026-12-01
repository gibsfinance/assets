import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { PUBLISHING_LOCK_KEY, withPublishingLock, type PublishingLockProvider } from './publish-lock'
import { freePublishingLock, heldPublishingLock } from './__testing__/publishing-lock-fakes'

/** A provider whose session records whether it was ended. */
const providerWith = (tryAcquire: () => Promise<boolean>) => {
  const end = vi.fn(async () => undefined)
  const provider: PublishingLockProvider = { open: async () => ({ tryAcquire, end }) }
  return { provider, end }
}

describe('PUBLISHING_LOCK_KEY', () => {
  it('is the first eight bytes of the SHA-256 of the lock name, with the top bit cleared', () => {
    const digest = createHash('sha256').update('gib:ipfs-publish').digest()
    const expected = digest.readBigUInt64BE(0) & 0x7fff_ffff_ffff_ffffn
    expect(PUBLISHING_LOCK_KEY).toBe(expected)
    expect(PUBLISHING_LOCK_KEY).toBeLessThan(2n ** 63n)
  })
})

describe('withPublishingLock', () => {
  it('runs the work and returns its result while the lock is free, then ends the session', async () => {
    const work = vi.fn(async () => 'published')
    const end = vi.fn(async () => undefined)
    const outcome = await withPublishingLock({ open: async () => ({ tryAcquire: async () => true, end }) }, work)
    expect(outcome).toEqual({ acquired: true, result: 'published' })
    expect(work).toHaveBeenCalledTimes(1)
    expect(end).toHaveBeenCalledTimes(1)
  })

  it('refuses without running the work when the lock is held, and still ends the session', async () => {
    const work = vi.fn(async () => 'never')
    const { provider, end } = providerWith(async () => false)
    expect(await withPublishingLock(provider, work)).toEqual({ acquired: false })
    expect(work).not.toHaveBeenCalled()
    expect(end).toHaveBeenCalledTimes(1)
  })

  it('ends the session and rethrows when the work throws', async () => {
    const { provider, end } = providerWith(async () => true)
    await expect(
      withPublishingLock(provider, async () => {
        throw new Error('pin failed')
      }),
    ).rejects.toThrow('pin failed')
    expect(end).toHaveBeenCalledTimes(1)
  })

  it('rethrows when the session cannot be opened, and runs nothing', async () => {
    const work = vi.fn(async () => 'never')
    const provider: PublishingLockProvider = {
      open: async () => {
        throw new Error('no connection')
      },
    }
    await expect(withPublishingLock(provider, work)).rejects.toThrow('no connection')
    expect(work).not.toHaveBeenCalled()
  })

  it('treats the shared fakes as a free and a held lock', async () => {
    expect(await withPublishingLock(freePublishingLock, async () => 1)).toEqual({ acquired: true, result: 1 })
    expect(await withPublishingLock(heldPublishingLock, async () => 1)).toEqual({ acquired: false })
  })
})
