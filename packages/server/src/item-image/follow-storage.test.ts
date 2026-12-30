import { beforeEach, describe, expect, it } from 'vitest'
import { createDrizzleHarness } from '../db/__testing__/drizzle-harness'
import { drizzleFollowStorage, listFollowProgress } from './follow-storage'

const harness = createDrizzleHarness()
const storage = drizzleFollowStorage(harness.db as never)
const A = `0x${'a'.repeat(40)}`
const target = { chainId: 1, contract: A }

beforeEach(() => {
  harness.reset()
})

describe('drizzleFollowStorage', () => {
  it('reads a pin with its configuration flag and standard, or none when there is no pin', async () => {
    harness.queueResult([])
    expect(await storage.pinFor(target)).toBeUndefined()
    harness.queueResult([{ fromConfiguration: true, standard: 'erc721' }])
    expect(await storage.pinFor(target)).toEqual({ fromConfiguration: true, standard: 'erc721' })
  })

  it('writes a configuration pin, and lists the configuration pins', async () => {
    harness.queueResult([])
    await storage.insertConfiguredPin({ ...target, standard: 'erc721' })
    harness.queueResult([{ chainId: 1, contract: A }])
    expect(await storage.configuredContracts()).toEqual([{ chainId: 1, contract: A }])
  })

  it('answers whether an item is stored', async () => {
    harness.queueResult([])
    expect(await storage.isItemStored(target, 5n)).toBe(false)
    harness.queueResult([{ tokenNumber: '5' }])
    expect(await storage.isItemStored(target, 5n)).toBe(true)
  })

  it('reads the cursor as a number, starting at zero, and writes and forgets it', async () => {
    harness.queueResult([])
    expect(await storage.readCursor(target)).toBe(0n)
    harness.queueResult([{ cursor: '7' }])
    expect(await storage.readCursor(target)).toBe(7n)
    harness.queueResult([])
    await storage.writeCursor(target, 9n)
    harness.queueResult([])
    await storage.forgetCursor(target)
    expect(harness.queries.map((query) => query.steps[0].method)).toEqual(['select', 'select', 'insert', 'delete'])
  })

  it('lists every cursor for the operator command', async () => {
    harness.queueResult([{ chainId: 1, contract: A, cursor: '3' }])
    expect(await listFollowProgress(harness.db as never)).toEqual([{ chainId: 1, contract: A, cursor: '3' }])
  })
})
