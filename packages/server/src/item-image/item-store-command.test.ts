import { describe, expect, it, vi } from 'vitest'
import { parseItemStoreCommand, runItemStoreCommand } from './item-store-command'

const CONTRACT = '0x00000000000000000000000000000000000000AA'

const output = () => ({ print: vi.fn(), printError: vi.fn() })

describe('parseItemStoreCommand', () => {
  it('reads pin with and without a note, and lowercases the address', () => {
    expect(parseItemStoreCommand(['pin', '1', CONTRACT])).toEqual({
      kind: 'pin',
      chainId: 1,
      contract: CONTRACT.toLowerCase(),
      note: null,
    })
    expect(parseItemStoreCommand(['pin', '369', CONTRACT, '--note', 'customer'])).toMatchObject({
      kind: 'pin',
      chainId: 369,
      note: 'customer',
    })
  })

  it('reads unpin and list', () => {
    expect(parseItemStoreCommand(['unpin', '1', CONTRACT])).toEqual({
      kind: 'unpin',
      chainId: 1,
      contract: CONTRACT.toLowerCase(),
    })
    expect(parseItemStoreCommand(['list'])).toEqual({ kind: 'list' })
  })

  it('refuses a missing verb, a chain id that is not a whole number, a bad address and stray arguments', () => {
    expect(parseItemStoreCommand([])).toMatchObject({ kind: 'usage' })
    expect(parseItemStoreCommand(['list', 'extra'])).toMatchObject({ kind: 'usage' })
    expect(parseItemStoreCommand(['pin', '0', CONTRACT])).toMatchObject({ kind: 'usage' })
    expect(parseItemStoreCommand(['pin', '1'])).toMatchObject({ kind: 'usage' })
    expect(parseItemStoreCommand(['pin', '1', '0x12'])).toMatchObject({ kind: 'usage' })
    expect(parseItemStoreCommand(['pin', '1', CONTRACT, '--note'])).toMatchObject({ kind: 'usage' })
    expect(parseItemStoreCommand(['pin', '1', CONTRACT, '--other', 'x'])).toMatchObject({ kind: 'usage' })
    expect(parseItemStoreCommand(['unpin', '1', CONTRACT, '--note', 'x'])).toMatchObject({ kind: 'usage' })
  })
})

describe('runItemStoreCommand', () => {
  const administration = () => ({
    pinContract: vi.fn(async () => undefined),
    unpinContract: vi.fn(async () => 3),
    listPinnedContracts: vi.fn(async () => [
      {
        chainId: 1,
        contract: CONTRACT.toLowerCase(),
        pinnedAt: new Date(0),
        ownerId: null,
        note: 'customer',
        fromConfiguration: false,
      },
      {
        chainId: 369,
        contract: CONTRACT.toLowerCase(),
        pinnedAt: new Date(0),
        ownerId: null,
        note: null,
        fromConfiguration: true,
      },
      {
        chainId: 8453,
        contract: CONTRACT.toLowerCase(),
        pinnedAt: new Date(0),
        ownerId: 'acct',
        note: null,
        fromConfiguration: false,
      },
    ]),
    listFollowProgress: vi.fn(async () => [{ chainId: 1, contract: CONTRACT.toLowerCase(), cursor: '4' }]),
  })

  it('pins through the store and reports it', async () => {
    const admin = administration()
    const io = output()
    expect(await runItemStoreCommand(['pin', '1', CONTRACT, '--note', 'customer'], io, admin)).toBe(0)
    expect(admin.pinContract).toHaveBeenCalledWith({ chainId: 1, contract: CONTRACT.toLowerCase(), note: 'customer' })
    expect(io.print).toHaveBeenCalledWith(`pinned 1 ${CONTRACT.toLowerCase()}`)
  })

  it('unpins through the store and says how many pictures became hot', async () => {
    const admin = administration()
    const io = output()
    expect(await runItemStoreCommand(['unpin', '1', CONTRACT], io, admin)).toBe(0)
    expect(admin.unpinContract).toHaveBeenCalledWith({ chainId: 1, contract: CONTRACT.toLowerCase() })
    expect(io.print).toHaveBeenCalledWith(`unpinned 1 ${CONTRACT.toLowerCase()}; 3 stored picture(s) are now hot`)
  })

  it('lists the pinned contracts, one line each, with a note only when there is one', async () => {
    const io = output()
    expect(await runItemStoreCommand(['list'], io, administration())).toBe(0)
    const pinnedAt = new Date(0).toISOString()
    expect(io.print).toHaveBeenNthCalledWith(1, `1 ${CONTRACT.toLowerCase()} ${pinnedAt} manual customer`)
    expect(io.print).toHaveBeenNthCalledWith(2, '  prewarm: next index 4')
    expect(io.print).toHaveBeenNthCalledWith(3, `369 ${CONTRACT.toLowerCase()} ${pinnedAt} configuration`)
    expect(io.print).toHaveBeenNthCalledWith(4, `8453 ${CONTRACT.toLowerCase()} ${pinnedAt} account`)
  })

  it('exits 2 and touches nothing for a wrong command line', async () => {
    const admin = administration()
    const io = output()
    expect(await runItemStoreCommand(['pin'], io, admin)).toBe(2)
    expect(io.printError).toHaveBeenCalled()
    expect(admin.pinContract).not.toHaveBeenCalled()
  })
})
