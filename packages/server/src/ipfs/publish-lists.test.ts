import { describe, expect, it, vi } from 'vitest'
import { hashBytes } from '../image-store/hash'
import { buildIpfsListSnapshot } from '../server/list/ipfs-snapshot'
import {
  mapWithConcurrency,
  publishListSnapshots,
  snapshotPinName,
  type PublishListsOptions,
  type PublishableList,
  type PublishRepository,
  type StoredSnapshot,
} from './publish-lists'

// The real builder loads the terminal renderer at import time, which cannot run under vitest, and it
// has tests of its own. The fake keeps what this module depends on: the bytes change when the list
// or its tokens change.
vi.mock('../server/list/ipfs-snapshot', () => ({
  buildIpfsListSnapshot: ({ list, tokens }: { list: { listId: string }; tokens: unknown[] }) =>
    Buffer.from(JSON.stringify({ listId: list.listId, tokens })),
}))

const LOGO_BASE = 'https://gib.show'

const servedList = (listId: string) => ({
  listId,
  name: listId,
  imageHash: null,
  ext: null,
  mode: null,
  uri: null,
  createdAt: '2026-11-01T10:00:00.000Z',
  major: 1,
  minor: 0,
  patch: 0,
})

const bytesFor = (listId: string, tokens: unknown[] = []): Buffer =>
  buildIpfsListSnapshot({ list: servedList(listId) as never, tokens: tokens as never, logoBaseUrl: LOGO_BASE })

const snapshot = (overrides: Partial<StoredSnapshot>): StoredSnapshot => ({
  listId: 'list-a',
  sha256: 'a'.repeat(64),
  cid: 'cid-default',
  publishedAtMs: 1_000,
  unpinnedAtMs: null,
  ...overrides,
})

type FakeRepositoryState = {
  lists?: PublishableList[]
  served?: Record<string, string | null>
  tokens?: unknown[]
  snapshots?: StoredSnapshot[]
}

/** An in-memory repository whose calls are recorded on spies. */
const fakeRepository = (state: FakeRepositoryState) => {
  const served = state.served ?? {}
  const repository = {
    listPublishableLists: vi.fn(async () => state.lists ?? []),
    currentList: vi.fn(async (providerKey: string, listKey: string) => {
      const listId = served[`${providerKey}/${listKey}`]
      return listId === undefined || listId === null ? null : servedList(listId)
    }),
    listTokens: vi.fn(async () => state.tokens ?? []),
    snapshotsOfList: vi.fn(async (listId: string) => (state.snapshots ?? []).filter((row) => row.listId === listId)),
    allSnapshots: vi.fn(async () => state.snapshots ?? []),
    recordSnapshot: vi.fn(async () => undefined),
    markUnpinned: vi.fn(async () => undefined),
  }
  return repository
}

const fakePinning = (outcomes: { add?: () => Promise<string> } = {}) => {
  let counter = 0
  return {
    add: vi.fn(outcomes.add ?? (async () => `cid-new-${(counter += 1)}`)),
    unpin: vi.fn(async (_cid: string) => undefined),
  }
}

const baseOptions = (
  overrides: Partial<Omit<PublishListsOptions, 'repository'>> & { repository: unknown },
): PublishListsOptions => ({
  dryRun: false,
  concurrency: 2,
  logoBaseUrl: LOGO_BASE,
  pinning: fakePinning() as never,
  store: { put: vi.fn(async () => ({ sha256: '', byteSize: 0 })) } as never,
  pacer: { turn: vi.fn(async () => undefined) },
  now: () => 9_999,
  ...overrides,
  repository: overrides.repository as PublishRepository,
})

describe('publishListSnapshots', () => {
  it('pins a list with no snapshot yet, stores the bytes, and records the CID', async () => {
    const repository = fakeRepository({
      lists: [{ providerKey: 'example', listKey: 'main' }],
      served: { 'example/main': 'list-a' },
      tokens: [{ tokenId: 't1' }],
    })
    const pinning = fakePinning()
    const store = { put: vi.fn(async () => ({ sha256: '', byteSize: 0 })) }
    const summary = await publishListSnapshots(
      baseOptions({ repository, pinning: pinning as never, store: store as never, dryRun: false }),
    )
    const bytes = bytesFor('list-a', [{ tokenId: 't1' }])
    expect(pinning.add).toHaveBeenCalledWith(bytes, { name: snapshotPinName('example/main', hashBytes(bytes)) })
    expect(store.put).toHaveBeenCalledWith(bytes)
    expect(repository.recordSnapshot).toHaveBeenCalledWith({
      listId: 'list-a',
      sha256: hashBytes(bytes),
      cid: 'cid-new-1',
      byteSize: bytes.byteLength,
      publishedAtMs: 9_999,
    })
    expect(summary).toEqual({
      dryRun: false,
      listsConsidered: 1,
      alreadyPublished: 0,
      newSnapshots: 1,
      unpinnedSnapshots: 0,
      failures: [],
    })
  })

  it('pins nothing in a dry run, and reports what it would pin', async () => {
    const repository = fakeRepository({
      lists: [{ providerKey: 'example', listKey: 'main' }],
      served: { 'example/main': 'list-a' },
    })
    const pinning = fakePinning()
    const summary = await publishListSnapshots(baseOptions({ repository, pinning: pinning as never, dryRun: true }))
    expect(pinning.add).not.toHaveBeenCalled()
    expect(repository.recordSnapshot).not.toHaveBeenCalled()
    expect(summary).toMatchObject({ dryRun: true, newSnapshots: 1 })
  })

  it('does nothing when the served version is already pinned', async () => {
    const bytes = bytesFor('list-a')
    const repository = fakeRepository({
      lists: [{ providerKey: 'example', listKey: 'main' }],
      served: { 'example/main': 'list-a' },
      snapshots: [snapshot({ listId: 'list-a', sha256: hashBytes(bytes), cid: 'cid-current' })],
    })
    const pinning = fakePinning()
    const summary = await publishListSnapshots(baseOptions({ repository, pinning: pinning as never }))
    expect(pinning.add).not.toHaveBeenCalled()
    expect(summary).toMatchObject({ listsConsidered: 1, alreadyPublished: 1, newSnapshots: 0 })
  })

  it('pins again the bytes that were unpinned earlier, and marks them pinned', async () => {
    const bytes = bytesFor('list-a')
    const repository = fakeRepository({
      lists: [{ providerKey: 'example', listKey: 'main' }],
      served: { 'example/main': 'list-a' },
      snapshots: [snapshot({ listId: 'list-a', sha256: hashBytes(bytes), cid: 'cid-old', unpinnedAtMs: 5 })],
    })
    const pinning = fakePinning()
    const summary = await publishListSnapshots(baseOptions({ repository, pinning: pinning as never }))
    expect(pinning.add).toHaveBeenCalledTimes(1)
    expect(summary).toMatchObject({ alreadyPublished: 0, newSnapshots: 1 })
  })

  it('continues past a list whose pin fails, and reports the failure', async () => {
    const repository = fakeRepository({
      lists: [
        { providerKey: 'bad', listKey: 'one' },
        { providerKey: 'good', listKey: 'two' },
      ],
      served: { 'bad/one': 'list-bad', 'good/two': 'list-good' },
    })
    const pinning = fakePinning({
      add: vi
        .fn<() => Promise<string>>()
        .mockRejectedValueOnce(new Error('pinning service is down'))
        .mockResolvedValueOnce('cid-good'),
    })
    const summary = await publishListSnapshots(baseOptions({ repository, pinning: pinning as never, concurrency: 1 }))
    expect(summary.newSnapshots).toBe(1)
    expect(summary.failures).toEqual([{ target: 'bad/one', message: 'pinning service is down' }])
    expect(repository.recordSnapshot).toHaveBeenCalledTimes(1)
  })

  it('reports a failure that is not an Error as text', async () => {
    const repository = fakeRepository({
      lists: [{ providerKey: 'example', listKey: 'main' }],
      served: { 'example/main': 'list-a' },
    })
    const pinning = fakePinning({ add: async () => Promise.reject('plain text') })
    const summary = await publishListSnapshots(baseOptions({ repository, pinning: pinning as never }))
    expect(summary.failures).toEqual([{ target: 'example/main', message: 'plain text' }])
  })

  it('skips a list with no served version without counting it', async () => {
    const repository = fakeRepository({
      lists: [{ providerKey: 'example', listKey: 'empty' }],
      served: { 'example/empty': null },
    })
    const summary = await publishListSnapshots(baseOptions({ repository }))
    expect(summary).toMatchObject({ listsConsidered: 0, newSnapshots: 0 })
  })

  it('limits the run to the given provider and list', async () => {
    const repository = fakeRepository({
      lists: [
        { providerKey: 'example', listKey: 'main' },
        { providerKey: 'example', listKey: 'other' },
        { providerKey: 'elsewhere', listKey: 'main' },
      ],
      served: { 'example/main': 'list-a', 'example/other': 'list-b', 'elsewhere/main': 'list-c' },
    })
    const byProvider = await publishListSnapshots(baseOptions({ repository, dryRun: true, providerKey: 'example' }))
    expect(byProvider.listsConsidered).toBe(2)
    const byList = await publishListSnapshots(
      baseOptions({ repository, dryRun: true, providerKey: 'example', listKey: 'main' }),
    )
    expect(byList.listsConsidered).toBe(1)
  })

  it('keeps the newest three pinned snapshots of a list, and unpins the older one', async () => {
    const repository = fakeRepository({
      snapshots: [
        snapshot({ sha256: '1'.repeat(64), cid: 'cid-oldest', publishedAtMs: 1 }),
        snapshot({ sha256: '2'.repeat(64), cid: 'cid-2', publishedAtMs: 2 }),
        snapshot({ sha256: '3'.repeat(64), cid: 'cid-3', publishedAtMs: 3 }),
        snapshot({ sha256: '4'.repeat(64), cid: 'cid-4', publishedAtMs: 4 }),
      ],
    })
    const pinning = fakePinning()
    const summary = await publishListSnapshots(baseOptions({ repository, pinning: pinning as never }))
    expect(pinning.unpin.mock.calls).toEqual([['cid-oldest']])
    expect(repository.markUnpinned).toHaveBeenCalledWith({
      listId: 'list-a',
      sha256: '1'.repeat(64),
      unpinnedAtMs: 9_999,
    })
    expect(summary.unpinnedSnapshots).toBe(1)
  })

  it('does not unpin a CID that a kept snapshot of another list still names', async () => {
    const shared = 'cid-shared'
    const repository = fakeRepository({
      snapshots: [
        snapshot({ listId: 'list-a', sha256: '1'.repeat(64), cid: shared, publishedAtMs: 1 }),
        snapshot({ listId: 'list-a', sha256: '2'.repeat(64), cid: 'cid-2', publishedAtMs: 2 }),
        snapshot({ listId: 'list-a', sha256: '3'.repeat(64), cid: 'cid-3', publishedAtMs: 3 }),
        snapshot({ listId: 'list-a', sha256: '4'.repeat(64), cid: 'cid-4', publishedAtMs: 4 }),
        snapshot({ listId: 'list-b', sha256: '5'.repeat(64), cid: shared, publishedAtMs: 1 }),
      ],
    })
    const pinning = fakePinning()
    const summary = await publishListSnapshots(baseOptions({ repository, pinning: pinning as never }))
    expect(pinning.unpin).not.toHaveBeenCalledWith(shared)
    expect(summary.unpinnedSnapshots).toBe(0)
  })

  it('keeps a CID pinned, and reports it, when its unpin fails', async () => {
    const repository = fakeRepository({
      snapshots: [
        snapshot({ sha256: '1'.repeat(64), cid: 'cid-stuck', publishedAtMs: 1 }),
        snapshot({ sha256: '2'.repeat(64), cid: 'cid-2', publishedAtMs: 2 }),
        snapshot({ sha256: '3'.repeat(64), cid: 'cid-3', publishedAtMs: 3 }),
        snapshot({ sha256: '4'.repeat(64), cid: 'cid-4', publishedAtMs: 4 }),
      ],
    })
    const pinning = fakePinning()
    pinning.unpin.mockRejectedValueOnce(new Error('unpin refused'))
    const summary = await publishListSnapshots(baseOptions({ repository, pinning: pinning as never }))
    expect(repository.markUnpinned).not.toHaveBeenCalled()
    expect(summary.unpinnedSnapshots).toBe(0)
    expect(summary.failures).toEqual([{ target: 'cid-stuck', message: 'unpin refused' }])
  })

  it('counts retention in a dry run without unpinning', async () => {
    const repository = fakeRepository({
      snapshots: [
        snapshot({ sha256: '1'.repeat(64), cid: 'cid-oldest', publishedAtMs: 1 }),
        snapshot({ sha256: '2'.repeat(64), cid: 'cid-2', publishedAtMs: 2 }),
        snapshot({ sha256: '3'.repeat(64), cid: 'cid-3', publishedAtMs: 3 }),
        snapshot({ sha256: '4'.repeat(64), cid: 'cid-4', publishedAtMs: 4 }),
      ],
    })
    const pinning = fakePinning()
    const summary = await publishListSnapshots(baseOptions({ repository, pinning: pinning as never, dryRun: true }))
    expect(pinning.unpin).not.toHaveBeenCalled()
    expect(repository.markUnpinned).not.toHaveBeenCalled()
    expect(summary.unpinnedSnapshots).toBe(1)
  })
})

describe('mapWithConcurrency', () => {
  it('returns nothing for nothing', async () => {
    expect(await mapWithConcurrency([], 4, async (item: number) => item)).toEqual([])
  })

  it('keeps the order of the items, however many run at once', async () => {
    const results = await mapWithConcurrency([1, 2, 3, 4, 5], 2, async (item) => {
      await new Promise((resolve) => setTimeout(resolve, 6 - item))
      return item * 10
    })
    expect(results).toEqual([10, 20, 30, 40, 50])
    expect(await mapWithConcurrency([1, 2], 9, async (item) => item)).toEqual([1, 2])
  })
})
