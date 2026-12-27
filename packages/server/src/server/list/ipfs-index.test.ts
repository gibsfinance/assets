import { describe, expect, it, vi } from 'vitest'
import {
  buildListIpfsIndex,
  createListIpfsIndexHandler,
  gatewayAddressesFor,
  PUBLIC_IPFS_GATEWAYS,
  type ListIpfsSnapshot,
} from './ipfs-index'
import { RETIRED_PUBLIC_GATEWAYS } from '@gibs/utils/fetch'

vi.mock('../../../config', () => ({ default: { cacheSeconds: 86400 } }))

const BASE = 'https://gib.show'

const row = (overrides: Partial<ListIpfsSnapshot>): ListIpfsSnapshot => ({
  cid: 'cid-default',
  sha256: 'a'.repeat(64),
  publishedAtMs: Date.UTC(2026, 10, 1),
  unpinnedAtMs: null,
  ...overrides,
})

describe('buildListIpfsIndex', () => {
  it('names the newest pinned snapshot and lists the older pinned ones', () => {
    const index = buildListIpfsIndex(
      [
        row({ cid: 'cid-old', publishedAtMs: Date.UTC(2026, 10, 1) }),
        row({ cid: 'cid-new', sha256: 'b'.repeat(64), publishedAtMs: Date.UTC(2026, 10, 3) }),
        row({ cid: 'cid-mid', publishedAtMs: Date.UTC(2026, 10, 2) }),
      ],
      BASE,
    )
    expect(index).toEqual({
      notice: null,
      cid: 'cid-new',
      sha256: 'b'.repeat(64),
      uri: 'ipfs://cid-new',
      gateways: gatewayAddressesFor(BASE, 'cid-new'),
      publishedAt: '2026-11-03T00:00:00.000Z',
      previous: [
        { cid: 'cid-mid', publishedAt: '2026-11-02T00:00:00.000Z' },
        { cid: 'cid-old', publishedAt: '2026-11-01T00:00:00.000Z' },
      ],
    })
  })

  it('lists only the two newest older snapshots, however many are pinned', () => {
    const index = buildListIpfsIndex(
      [1, 2, 3, 4, 5].map((day) => row({ cid: `cid-${day}`, sha256: String(day).repeat(64), publishedAtMs: day })),
      BASE,
    )
    expect(index?.cid).toBe('cid-5')
    expect(index?.previous.map((entry) => entry.cid)).toEqual(['cid-4', 'cid-3'])
  })

  it('leaves out unpinned snapshots', () => {
    const index = buildListIpfsIndex(
      [row({ cid: 'cid-gone', publishedAtMs: Date.UTC(2026, 10, 9), unpinnedAtMs: Date.UTC(2026, 10, 10) })],
      BASE,
    )
    expect(index).toBeNull()
  })

  it('returns null for a list that was never published', () => {
    expect(buildListIpfsIndex([], BASE)).toBeNull()
  })
})

describe('gatewayAddressesFor', () => {
  it('puts this server first, then the public gateways', () => {
    expect(gatewayAddressesFor(BASE, 'cid-1')).toEqual([
      'https://gib.show/ipfs/cid-1',
      'https://ipfs.filebase.io/ipfs/cid-1',
      'https://gateway.pinata.cloud/ipfs/cid-1',
    ])
  })

  it('never names a gateway that refuses servers', () => {
    const hosts = PUBLIC_IPFS_GATEWAYS.map((gateway) => new URL(gateway).hostname)
    expect(hosts.filter((host) => RETIRED_PUBLIC_GATEWAYS.has(host))).toEqual([])
  })
})

const runHandler = async (options: Parameters<typeof createListIpfsIndexHandler>[0]) => {
  const sent: { status?: number; body?: unknown; headers: Record<string, string> } = { headers: {} }
  const response = {
    set: (name: string, value: string) => {
      sent.headers[name] = value
      return response
    },
    json: (body: unknown) => {
      sent.body = body
      return response
    },
  }
  let thrown: unknown
  try {
    await createListIpfsIndexHandler(options)(
      { params: { providerKey: 'example', listKey: 'main' } } as never,
      response as never,
      (() => undefined) as never,
    )
  } catch (error) {
    thrown = error
  }
  return { sent, thrown }
}

describe('createListIpfsIndexHandler', () => {
  it('answers with the index and a cache lifetime', async () => {
    const { sent, thrown } = await runHandler({
      currentList: async () => ({ listId: 'list-a' }),
      snapshotsOfList: async () => [row({ cid: 'cid-1' })],
      currentNotice: async () => null,
      publicBaseUrl: BASE,
    })
    expect(thrown).toBeUndefined()
    expect(sent.body).toMatchObject({ cid: 'cid-1', uri: 'ipfs://cid-1' })
    expect(sent.headers['cache-control']).toBe('public, max-age=86400')
  })

  it('answers 404 when the list is not served', async () => {
    const { thrown } = await runHandler({
      currentList: async () => null,
      snapshotsOfList: async () => [],
      currentNotice: async () => null,
      publicBaseUrl: BASE,
    })
    expect(thrown).toMatchObject({ status: 404 })
  })

  it('answers 404 when the list has no pinned snapshot', async () => {
    const { thrown } = await runHandler({
      currentList: async () => ({ listId: 'list-a' }),
      snapshotsOfList: async () => [],
      currentNotice: async () => null,
      publicBaseUrl: BASE,
    })
    expect(thrown).toMatchObject({ status: 404 })
  })
})

describe('buildListIpfsIndex notice', () => {
  const snapshot = { cid: 'cid-only', sha256: 'a'.repeat(64), publishedAtMs: 1, unpinnedAtMs: null }

  it('names no notice when none is given', () => {
    expect(buildListIpfsIndex([snapshot], 'https://gib.show')?.notice).toBeNull()
  })

  it('names the pinned notice as an ipfs address', () => {
    expect(buildListIpfsIndex([snapshot], 'https://gib.show', { cid: 'cid-notice' })?.notice).toEqual({
      cid: 'cid-notice',
      uri: 'ipfs://cid-notice',
    })
  })
})
