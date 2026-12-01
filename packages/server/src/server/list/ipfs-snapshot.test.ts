import { vi } from 'vitest'

// The real utils module loads the terminal renderer at import time, which cannot run under vitest.
// The mock keeps the one contract this module depends on: the base address reaches `directUri`.
vi.mock('../../utils', () => ({
  directUri: (
    { imageHash, ext, mode, uri }: { imageHash?: string; ext?: string; mode?: string; uri?: string },
    baseUrl = 'http://configured.test',
  ) => (mode === 'link' ? uri : imageHash && ext ? `${baseUrl}/image/direct/${imageHash}${ext}` : undefined),
}))
vi.mock('../../db', async () => {
  const { normalizeProvidedId } = await vi.importActual<typeof import('../../db/provided-id')>('../../db/provided-id')
  return { normalizeProvidedId }
})
vi.mock('../../db/drizzle', () => ({ getDrizzle: vi.fn() }))
vi.mock('../../db/schema', () => ({
  listToken: { listId: 'listToken.listId', listTokenOrderId: 'listToken.listTokenOrderId' },
}))
import { describe, expect, it } from 'vitest'
import {
  buildIpfsListSnapshot,
  canonicalJson,
  compareText,
  type SnapshotList,
  type SnapshotTokenRow,
} from './ipfs-snapshot'

const BASE = 'https://gib.show'

const list: SnapshotList = {
  listId: 'list-1',
  name: 'Example list',
  imageHash: 'a'.repeat(64),
  ext: '.png',
  mode: null,
  uri: null,
  createdAt: '2026-11-01T10:00:00.000Z',
  major: 1,
  minor: 2,
  patch: 3,
}

const row = (overrides: Partial<Record<string, unknown>>): SnapshotTokenRow =>
  ({
    chainId: 'eip155:369',
    providedId: '0x2fa878ab3f87cc1c9737fc071b08f640fcb2a6c4',
    tokenId: 'token-a',
    name: 'Alpha',
    symbol: 'ALP',
    decimals: 18,
    imageHash: 'a'.repeat(64),
    ext: '.png',
    mode: null,
    uri: null,
    providerKey: 'example',
    listKey: 'main',
    ...overrides,
  }) as unknown as SnapshotTokenRow

const rows = [
  row({}),
  row({
    chainId: 'eip155:1',
    providedId: '0x0000000000000000000000000000000000000001',
    tokenId: 'token-b',
    name: 'Beta',
    symbol: 'BET',
  }),
  row({
    chainId: 'eip155:369',
    providedId: '0x00000000000000000000000000000000000000aa',
    tokenId: 'token-c',
    name: 'Gamma',
    symbol: 'GAM',
  }),
]

const build = (tokens: readonly SnapshotTokenRow[], overrides: Partial<SnapshotList> = {}) =>
  buildIpfsListSnapshot({ list: { ...list, ...overrides }, tokens, logoBaseUrl: BASE })

describe('buildIpfsListSnapshot', () => {
  it('gives the same bytes for the same rows, built twice', () => {
    expect(build(rows).equals(build(rows))).toBe(true)
  })

  it('gives the same bytes when the rows arrive in another order', () => {
    const reversed = [...rows].reverse()
    expect(build(reversed).equals(build(rows))).toBe(true)
  })

  it('gives different bytes when one token changes', () => {
    const renamed = rows.map((entry) => (entry.tokenId === 'token-b' ? row({ ...entry, name: 'Beta Two' }) : entry))
    expect(build(renamed).equals(build(rows))).toBe(false)
    expect(build(renamed).toString('utf8')).toContain('Beta Two')
  })

  it('names logo addresses on the configured base, not on the request host', () => {
    const body = JSON.parse(build(rows).toString('utf8')) as { logoURI: string; tokens: { logoURI: string }[] }
    expect(body.logoURI).toBe(`${BASE}/image/direct/${'a'.repeat(64)}.png`)
    expect(body.tokens.every((token) => token.logoURI.startsWith(`${BASE}/image/direct/`))).toBe(true)
  })

  it('takes the timestamp from the version creation time, not the clock', () => {
    const body = JSON.parse(build(rows).toString('utf8')) as { timestamp: string; version: unknown }
    expect(body.timestamp).toBe('2026-11-01T10:00:00.000Z')
    expect(body.version).toEqual({ major: 1, minor: 2, patch: 3 })
  })

  it('sorts tokens by chain and address', () => {
    const body = JSON.parse(build(rows).toString('utf8')) as { tokens: { chainIdentifier: string; address: string }[] }
    const keys = body.tokens.map((token) => `${token.chainIdentifier}:${token.address}`)
    expect([...keys].sort()).toEqual(keys)
  })

  it('picks the same winner among duplicate rows whatever their order', () => {
    const duplicates = [row({ tokenId: 'token-z', name: 'Zeta' }), row({ tokenId: 'token-y', name: 'Yota' })]
    expect(build(duplicates).equals(build([...duplicates].reverse()))).toBe(true)
  })

  it('ends with a newline and has no whitespace-dependent key order', () => {
    const text = build(rows).toString('utf8')
    expect(text.endsWith('\n')).toBe(true)
    expect(text.indexOf('"logoURI"')).toBeLessThan(text.indexOf('"name"'))
  })
})

describe('canonicalJson', () => {
  it('sorts keys at every depth and keeps array order', () => {
    expect(canonicalJson({ b: [{ d: 1, c: 2 }], a: 0 })).toBe('{"a":0,"b":[{"c":2,"d":1}]}\n')
  })
})

describe('buildIpfsListSnapshot edge cases', () => {
  it('leaves out sources when no row names a provider, and writes an empty name for no name', () => {
    const bare = [row({ providerKey: undefined, listKey: undefined, tokenId: 'bare' })]
    const body = JSON.parse(build(bare, { name: null }).toString('utf8')) as {
      name: string
      tokens: { sources?: unknown }[]
    }
    expect(body.name).toBe('')
    expect(body.tokens[0].sources).toBeUndefined()
  })

  it('sorts the sources of a token that several lists name', () => {
    const shared = [
      row({ providerKey: 'zeta', listKey: 'main', tokenId: 'shared-z' }),
      row({ providerKey: 'alpha', listKey: 'main', tokenId: 'shared-a' }),
    ]
    const body = JSON.parse(build(shared).toString('utf8')) as { tokens: { sources?: string[] }[] }
    expect(body.tokens[0].sources).toEqual(['alpha/main', 'zeta/main'])
  })

  it('keeps null, boolean, number and string values as they are in canonical JSON', () => {
    expect(canonicalJson({ z: null, y: 'text', x: 2, w: true })).toBe('{"w":true,"x":2,"y":"text","z":null}\n')
  })
})

describe('buildIpfsListSnapshot fallbacks', () => {
  it('falls back to zero for a missing version field, and orders text by code unit', () => {
    const noTokenId = [row({ tokenId: undefined }), row({ tokenId: 'with-id' })]
    const body = JSON.parse(build(noTokenId, { major: 0, minor: undefined as never, patch: 0 }).toString('utf8')) as {
      version: unknown
    }
    expect(body.version).toEqual({ major: 0, minor: 0, patch: 0 })
    expect(compareText('a', 'a')).toBe(0)
    expect(compareText('b', 'a')).toBe(1)
    expect(compareText('a', 'b')).toBe(-1)
  })
})
