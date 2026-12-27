import { beforeEach, describe, expect, it, vi } from 'vitest'

const { configuredGateways, ipfsFetch, failureLog } = vi.hoisted(() => ({
  configuredGateways: ['https://gateway-a.example/ipfs/'],
  ipfsFetch: vi.fn(),
  failureLog: vi.fn(),
}))
// The project's fetch wrapper hands every request to this function with the configured gateways.
// Mocking here, rather than the wrapper, keeps the real rewrite and guard wiring under test.
vi.mock('./../args/ipfs', () => ({ ipfs: () => ({ ipfs: configuredGateways }) }))
vi.mock('@gibs/utils/fetch', () => ({ fetch: (...args: unknown[]) => ipfsFetch(...args) }))
vi.mock('@gibs/utils', () => ({
  failureLog,
  limitBy: () => ({ map: async <T, U>(items: T[], fn: (item: T) => Promise<U>) => Promise.all(items.map(fn)) }),
}))

import { METADATA_DOCUMENT_MAX_BYTES, resolveIssuerImages } from './solana-metadata-image'
import { decodeBase58, metaplexMetadataAddress } from './solana-metadata-parse'
import type { SolanaRpc } from './solana-rpc'

// Real mints, so each decodes to the 32 bytes a Metaplex address needs.
const MINT_WITH_EXTENSION = 'So11111111111111111111111111111111111111112'
const MINT_WITH_METAPLEX = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const MINT_WITHOUT_METADATA = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'
const OTHER_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'
const METADATA_URL = 'https://issuer.example/token.json'
const LOGO_URL = 'https://issuer.example/logo.png'
const signal = new AbortController().signal

/** A Metaplex record for `mint` whose uri is `uri`, laid out as the program stores it. */
const metaplexRecordBase64 = (mint: string, uri: string): string => {
  const strings = [...['Name', 'SYM', uri].flatMap((text) => [text.length, 0, 0, 0, ...new TextEncoder().encode(text)])]
  const bytes = Uint8Array.from([4, ...new Uint8Array(32), ...decodeBase58(mint)!, ...strings])
  return Buffer.from(bytes).toString('base64')
}

/**
 * An JSON-RPC whose `jsonParsed` read answers from `mintAccounts`, and whose `base64` read returns the
 * Metaplex record stored for each metadata address (or `null`).
 */
const fakeRpc = (
  mintAccounts: Record<string, unknown>,
  metaplexRecords: Record<string, string | null> = {},
): SolanaRpc => ({
  getMultipleAccounts: vi.fn(async (addresses: string[], encoding: 'jsonParsed' | 'base64') => {
    if (encoding === 'jsonParsed') {
      return addresses.map((address) => (address in mintAccounts ? { data: mintAccounts[address] } : null))
    }
    return addresses.map((address) => {
      const record = metaplexRecords[address]
      return record ? { data: [record, 'base64'] } : null
    })
  }),
})

const token2022Account = (uri: string) => ({
  parsed: { info: { extensions: [{ extension: 'tokenMetadata', state: { uri } }] } },
})

const jsonResponse = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })

beforeEach(() => {
  ipfsFetch.mockReset()
  failureLog.mockReset()
  ipfsFetch.mockImplementation(async () => jsonResponse({ image: LOGO_URL }))
})

describe('resolveIssuerImages', () => {
  it('follows a Token-2022 mint to the logo its metadata document names', async () => {
    const rpc = fakeRpc({ [MINT_WITH_EXTENSION]: token2022Account(METADATA_URL) })

    const images = await resolveIssuerImages({ mints: [MINT_WITH_EXTENSION], rpc, signal })

    expect(images).toEqual([{ mint: MINT_WITH_EXTENSION, imageAddress: LOGO_URL }])
    expect(rpc.getMultipleAccounts).toHaveBeenNthCalledWith(1, [MINT_WITH_EXTENSION], 'jsonParsed', signal)
  })

  it('reads the Metaplex record for a mint without a Token-2022 uri, and checks it names the mint', async () => {
    const metadataAddress = metaplexMetadataAddress(MINT_WITH_METAPLEX)!
    const rpc = fakeRpc({}, { [metadataAddress]: metaplexRecordBase64(MINT_WITH_METAPLEX, METADATA_URL) })

    const images = await resolveIssuerImages({ mints: [MINT_WITH_METAPLEX], rpc, signal })

    expect(images).toEqual([{ mint: MINT_WITH_METAPLEX, imageAddress: LOGO_URL }])
    expect(rpc.getMultipleAccounts).toHaveBeenNthCalledWith(2, [metadataAddress], 'base64', signal)
  })

  it('leaves out a mint whose metadata is empty, missing, not base64 or names another mint', async () => {
    const metadataAddress = metaplexMetadataAddress(MINT_WITHOUT_METADATA)!
    const otherMintRecord = metaplexRecordBase64(OTHER_MINT, METADATA_URL)
    const emptyUri = metaplexRecordBase64(MINT_WITHOUT_METADATA, '')
    const rpc = fakeRpc({ [MINT_WITH_EXTENSION]: token2022Account('') }, { [metadataAddress]: emptyUri })

    expect(await resolveIssuerImages({ mints: [MINT_WITH_EXTENSION], rpc, signal })).toEqual([])
    expect(await resolveIssuerImages({ mints: [MINT_WITHOUT_METADATA], rpc, signal })).toEqual([])

    const wrongMint = fakeRpc({}, { [metadataAddress]: otherMintRecord })
    expect(await resolveIssuerImages({ mints: [MINT_WITHOUT_METADATA], rpc: wrongMint, signal })).toEqual([])

    const notBase64 = fakeRpc({}, {})
    notBase64.getMultipleAccounts = vi.fn(async (addresses: string[], encoding: string) =>
      encoding === 'jsonParsed' ? [null] : addresses.map(() => ({ data: { not: 'base64' } })),
    )
    expect(await resolveIssuerImages({ mints: [MINT_WITHOUT_METADATA], rpc: notBase64, signal })).toEqual([])
  })

  it('sends only well-formed 32-byte mints to the JSON-RPC, so one bad list entry cannot fail the pass', async () => {
    const rpc = fakeRpc({ [MINT_WITH_EXTENSION]: token2022Account(METADATA_URL) })
    const malformed = ['0OIl0OIl', '1111', 'A'.repeat(500), MINT_WITH_EXTENSION.slice(0, 40)]

    const images = await resolveIssuerImages({ mints: [...malformed, MINT_WITH_EXTENSION], rpc, signal })

    expect(images).toEqual([{ mint: MINT_WITH_EXTENSION, imageAddress: LOGO_URL }])
    expect(rpc.getMultipleAccounts).toHaveBeenNthCalledWith(1, [MINT_WITH_EXTENSION], 'jsonParsed', signal)
    expect(JSON.stringify(failureLog.mock.calls)).toContain('malformed mint addresses')
  })

  it('routes the metadata document through the project fetch, with the gateways and the guarded dispatcher', async () => {
    const rpc = fakeRpc({ [MINT_WITH_EXTENSION]: token2022Account('ipfs://QmMetadata/token.json') })

    await resolveIssuerImages({ mints: [MINT_WITH_EXTENSION], rpc, signal })

    expect(ipfsFetch).toHaveBeenCalledTimes(1)
    const [url, options, domains] = ipfsFetch.mock.calls[0] as unknown as [string, { dispatcher?: unknown }, string[]]
    expect(url).toBe('ipfs://QmMetadata/token.json')
    expect(domains).toBe(configuredGateways)
    expect(options.dispatcher).toBeDefined()
  })

  it('logs a metadata document that fails to load, names it without its query secrets, and skips the mint', async () => {
    ipfsFetch.mockImplementation(async () => jsonResponse({}, 503))
    const rpc = fakeRpc({ [MINT_WITH_EXTENSION]: token2022Account('https://issuer.example/token.json?apiKey=secret') })

    expect(await resolveIssuerImages({ mints: [MINT_WITH_EXTENSION], rpc, signal })).toEqual([])
    expect(failureLog).toHaveBeenCalledTimes(1)
    const logged = JSON.stringify(failureLog.mock.calls[0])
    expect(logged).toContain('apiKey=redacted')
    expect(logged).not.toContain('secret')
  })

  it('logs a document that is not JSON, or that has no image, as a failure only when it cannot be read', async () => {
    ipfsFetch.mockImplementation(async () => new Response('<html>'))
    const rpc = fakeRpc({ [MINT_WITH_EXTENSION]: token2022Account(METADATA_URL) })

    expect(await resolveIssuerImages({ mints: [MINT_WITH_EXTENSION], rpc, signal })).toEqual([])
    expect(failureLog).toHaveBeenCalledTimes(1)

    ipfsFetch.mockImplementation(async () => jsonResponse({ name: 'no logo' }))
    expect(await resolveIssuerImages({ mints: [MINT_WITH_EXTENSION], rpc, signal })).toEqual([])
    expect(failureLog).toHaveBeenCalledTimes(1)
  })

  it('skips a metadata document over the size limit without reading the rest of it', async () => {
    let pulled = 0
    const endless = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        pulled += 1
        controller.enqueue(new Uint8Array(16 * 1024).fill(32))
      },
    })
    ipfsFetch.mockImplementation(async () => new Response(endless))
    const rpc = fakeRpc({ [MINT_WITH_EXTENSION]: token2022Account(METADATA_URL) })

    expect(await resolveIssuerImages({ mints: [MINT_WITH_EXTENSION], rpc, signal })).toEqual([])
    expect(JSON.stringify(failureLog.mock.calls[0])).toContain(`over ${METADATA_DOCUMENT_MAX_BYTES} bytes`)
    expect(pulled * 16 * 1024).toBeLessThan(METADATA_DOCUMENT_MAX_BYTES * 2)
  })

  it('gives up on a metadata document that never finishes, and keeps the other mints', async () => {
    ipfsFetch
      .mockImplementationOnce(
        (_address: unknown, init: RequestInit) =>
          new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason))),
      )
      .mockImplementationOnce(async () => jsonResponse({ image: LOGO_URL }))
    const rpc = fakeRpc({
      [MINT_WITH_EXTENSION]: token2022Account('https://silent.example/a.json'),
      [MINT_WITHOUT_METADATA]: token2022Account('https://second.example/b.json'),
    })

    const images = await resolveIssuerImages({
      mints: [MINT_WITH_EXTENSION, MINT_WITHOUT_METADATA],
      rpc,
      signal,
      documentTimeoutMs: 20,
    })

    expect(images).toEqual([{ mint: MINT_WITHOUT_METADATA, imageAddress: LOGO_URL }])
    expect(failureLog).toHaveBeenCalledTimes(1)
  })

  it('logs a metadata document whose request throws, and keeps the other mints', async () => {
    ipfsFetch
      .mockImplementationOnce(async () => {
        throw new Error('connection refused')
      })
      .mockImplementationOnce(async () => jsonResponse({ image: LOGO_URL }))
    const rpc = fakeRpc({
      [MINT_WITH_EXTENSION]: token2022Account('https://first.example/a.json'),
      [MINT_WITHOUT_METADATA]: token2022Account('https://second.example/b.json'),
    })

    const images = await resolveIssuerImages({
      mints: [MINT_WITH_EXTENSION, MINT_WITHOUT_METADATA],
      rpc,
      signal,
    })

    expect(images).toEqual([{ mint: MINT_WITHOUT_METADATA, imageAddress: LOGO_URL }])
    expect(failureLog).toHaveBeenCalledTimes(1)
  })
})
