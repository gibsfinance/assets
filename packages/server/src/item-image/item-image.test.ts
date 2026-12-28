import { describe, expect, it, vi } from 'vitest'
import { REMOTE_IMAGE_SHED } from '../server/image/remote-image'
import type { ContractRead, ContractReadOutcome } from './chain-reader'
import {
  createAnswerCache,
  createItemImageService,
  extensionOfAddress,
  EMBEDDED_PICTURE_TTL_MS,
  extensionOfMediaType,
  type ItemImageDependencies,
  type ItemImageRequest,
  mediaTypeOfExtension,
  NOT_FOUND_TTL_MS,
} from './item-image'
import { INTERFACE_IDS } from './standards'

const ok = (value: unknown): ContractReadOutcome => ({ ok: true, value })
const reverted: ContractReadOutcome = { ok: false, reason: 'reverted' }
const unavailable: ContractReadOutcome = { ok: false, reason: 'unavailable' }

const REQUEST: ItemImageRequest = { chainId: 1, address: '0x0000000000000000000000000000000000000001', tokenNumber: 7n }

/** A contract that supports the listed interface ids and answers `tokenURI` or `uri` as given. */
const contractWith = ({
  supports = [INTERFACE_IDS.erc165],
  tokenUri = ok('https://meta.example/7.json'),
  supportsOutcome,
}: {
  supports?: string[]
  tokenUri?: ContractReadOutcome
  supportsOutcome?: ContractReadOutcome
}) =>
  vi.fn(async (_chainId: number, read: ContractRead): Promise<ContractReadOutcome> => {
    if (read.functionName === 'supportsInterface') {
      if (supportsOutcome) return supportsOutcome
      return ok(supports.includes(read.args[0] as string))
    }
    return tokenUri
  })

const documentUri = (document: unknown) =>
  `data:application/json;base64,${Buffer.from(JSON.stringify(document)).toString('base64')}`

const dependenciesWith = (overrides: Partial<ItemImageDependencies> = {}): ItemImageDependencies => ({
  readContract: contractWith({ supports: [INTERFACE_IDS.erc165, INTERFACE_IDS.erc721] }),
  fetchText: async () => '{"image":"https://img.example/7.png"}',
  loadRemote: async () => Buffer.from('png-bytes'),
  sanitizeEmbedded: async (bytes) => ({ status: 'sanitized', bytes }),
  now: () => 0,
  ...overrides,
})

describe('createItemImageService', () => {
  it('serves a remote picture of an ERC-721 token, with its media type', async () => {
    const loadRemote = vi.fn(async () => Buffer.from('png-bytes'))
    const answer = createItemImageService(dependenciesWith({ loadRemote }))
    expect(await answer(REQUEST)).toEqual({ kind: 'image', mediaType: 'image/png', bytes: Buffer.from('png-bytes') })
    expect(loadRemote).toHaveBeenCalledWith({ uri: 'https://img.example/7.png', ext: '.png' })
  })

  it('substitutes the id into an ERC-1155 URI before reading it', async () => {
    const readContract = contractWith({
      supports: [INTERFACE_IDS.erc165, INTERFACE_IDS.erc1155],
      tokenUri: ok('https://meta/{id}.json'),
    })
    const fetchText = vi.fn(async () => '{"image":"https://img/7.png"}')
    const answer = createItemImageService(dependenciesWith({ readContract, fetchText }))
    await answer(REQUEST)
    expect(fetchText).toHaveBeenCalledWith(`https://meta/${'0'.repeat(63)}7.json`)
  })

  it('serves a picture embedded in a data token address, through the sanitizer', async () => {
    const svg = `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`
    const readContract = contractWith({
      supports: [INTERFACE_IDS.erc165, INTERFACE_IDS.erc721],
      tokenUri: ok(documentUri({ image: svg })),
    })
    const sanitizeEmbedded = vi.fn(async () => ({
      status: 'sanitized' as const,
      bytes: Buffer.from('<svg clean="1"/>'),
    }))
    const fetchText = vi.fn(async () => null)
    const answer = createItemImageService(dependenciesWith({ readContract, sanitizeEmbedded, fetchText }))
    expect(await answer(REQUEST)).toEqual({
      kind: 'image',
      mediaType: 'image/svg+xml',
      bytes: Buffer.from('<svg clean="1"/>'),
    })
    expect(sanitizeEmbedded).toHaveBeenCalledWith(Buffer.from('<svg/>'), '.svg')
    expect(fetchText).not.toHaveBeenCalled()
  })

  it('refuses an embedded picture the sanitizer rejects, and remembers it', async () => {
    const svg = `data:image/svg+xml;base64,${Buffer.from('<bad/>').toString('base64')}`
    const readContract = contractWith({
      supports: [INTERFACE_IDS.erc165, INTERFACE_IDS.erc721],
      tokenUri: ok(documentUri({ image: svg })),
    })
    const sanitizeEmbedded = async () => ({ status: 'refused' as const, message: 'refused' })
    const answer = createItemImageService(dependenciesWith({ readContract, sanitizeEmbedded }))
    expect(await answer(REQUEST)).toEqual({ kind: 'not-found', reason: 'refused-picture' })
  })

  it('treats a sanitizer cut-off like a refusal', async () => {
    const svg = `data:image/svg+xml;base64,${Buffer.from('<slow/>').toString('base64')}`
    const readContract = contractWith({
      supports: [INTERFACE_IDS.erc165, INTERFACE_IDS.erc721],
      tokenUri: ok(documentUri({ image: svg })),
    })
    const answer = createItemImageService(
      dependenciesWith({ readContract, sanitizeEmbedded: async () => ({ status: 'cut-off' as const }) }),
    )
    expect(await answer(REQUEST)).toEqual({ kind: 'not-found', reason: 'refused-picture' })
  })

  it.each([
    ['unavailable', { status: 'unavailable' as const, message: 'no worker' }],
    ['expired-in-queue', { status: 'expired-in-queue' as const }],
  ])('answers unavailable when the sanitizer is %s, and asks again next time', async (_label, attempt) => {
    const svg = `data:image/svg+xml;base64,${Buffer.from('<busy/>').toString('base64')}`
    const readContract = contractWith({
      supports: [INTERFACE_IDS.erc165, INTERFACE_IDS.erc721],
      tokenUri: ok(documentUri({ image: svg })),
    })
    const sanitizeEmbedded = vi.fn(async () => attempt)
    const answer = createItemImageService(dependenciesWith({ readContract, sanitizeEmbedded }))
    expect(await answer(REQUEST)).toEqual({ kind: 'unavailable' })
    expect(await answer(REQUEST)).toEqual({ kind: 'unavailable' })
    expect(sanitizeEmbedded).toHaveBeenCalledTimes(2)
  })

  it('keeps a sanitized embedded picture for a short time, without sanitizing it again', async () => {
    const svg = `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`
    const readContract = contractWith({
      supports: [INTERFACE_IDS.erc165, INTERFACE_IDS.erc721],
      tokenUri: ok(documentUri({ image: svg })),
    })
    let clock = 0
    const sanitizeEmbedded = vi.fn(async (bytes: Buffer) => ({ status: 'sanitized' as const, bytes }))
    const answer = createItemImageService(dependenciesWith({ readContract, sanitizeEmbedded, now: () => clock }))
    const first = await answer(REQUEST)
    clock = EMBEDDED_PICTURE_TTL_MS - 1
    expect(await answer(REQUEST)).toEqual(first)
    clock = EMBEDDED_PICTURE_TTL_MS
    expect(await answer(REQUEST)).toEqual(first)
    expect(sanitizeEmbedded).toHaveBeenCalledTimes(2)
  })

  it('refuses an embedded picture of a type the sanitizer does not take', async () => {
    const bmp = `data:image/bmp;base64,${Buffer.from('bm').toString('base64')}`
    const readContract = contractWith({
      supports: [INTERFACE_IDS.erc165, INTERFACE_IDS.erc721],
      tokenUri: ok(documentUri({ image: bmp })),
    })
    expect(await createItemImageService(dependenciesWith({ readContract }))(REQUEST)).toEqual({
      kind: 'not-found',
      reason: 'unsupported-picture-type',
    })
  })

  it('refuses a remote picture whose address names no supported type', async () => {
    const fetchText = async () => '{"image":"https://img.example/7"}'
    expect(await createItemImageService(dependenciesWith({ fetchText }))(REQUEST)).toEqual({
      kind: 'not-found',
      reason: 'unsupported-picture-type',
    })
  })

  it('answers refused-picture when the loader refuses the remote picture', async () => {
    const answer = createItemImageService(dependenciesWith({ loadRemote: async () => null }))
    expect(await answer(REQUEST)).toEqual({ kind: 'not-found', reason: 'refused-picture' })
  })

  it('answers unavailable, not a verdict, when the loader sheds the request', async () => {
    const answer = createItemImageService(dependenciesWith({ loadRemote: async () => REMOTE_IMAGE_SHED }))
    expect(await answer(REQUEST)).toEqual({ kind: 'unavailable' })
  })

  it('answers no-picture when the metadata holds no picture', async () => {
    const answer = createItemImageService(dependenciesWith({ fetchText: async () => '{"name":"x"}' }))
    expect(await answer(REQUEST)).toEqual({ kind: 'not-found', reason: 'no-picture' })
  })

  it('answers not-an-item-contract for a contract with no item standard, and does not read its token', async () => {
    const readContract = contractWith({ supports: [] })
    const answer = createItemImageService(dependenciesWith({ readContract }))
    expect(await answer(REQUEST)).toEqual({ kind: 'not-found', reason: 'not-an-item-contract' })
    expect(readContract.mock.calls.map(([, read]) => read.functionName)).not.toContain('tokenURI')
  })

  it('treats a contract that reverts on supportsInterface as not an item contract', async () => {
    const readContract = contractWith({ supportsOutcome: reverted })
    expect(await createItemImageService(dependenciesWith({ readContract }))(REQUEST)).toEqual({
      kind: 'not-found',
      reason: 'not-an-item-contract',
    })
  })

  it('answers no-such-token when the token read reverts', async () => {
    const readContract = contractWith({ supports: [INTERFACE_IDS.erc165, INTERFACE_IDS.erc721], tokenUri: reverted })
    expect(await createItemImageService(dependenciesWith({ readContract }))(REQUEST)).toEqual({
      kind: 'not-found',
      reason: 'no-such-token',
    })
  })

  it('answers unavailable, and keeps no answer, when the chain cannot be reached', async () => {
    const readContract = vi.fn(async () => unavailable)
    const answer = createItemImageService(dependenciesWith({ readContract }))
    expect(await answer(REQUEST)).toEqual({ kind: 'unavailable' })
    expect(await answer(REQUEST)).toEqual({ kind: 'unavailable' })
    expect(readContract).toHaveBeenCalledTimes(2)
  })

  it('rethrows an error that is not a chain failure', async () => {
    const answer = createItemImageService(
      dependenciesWith({
        loadRemote: async () => {
          throw new Error('bug')
        },
      }),
    )
    await expect(answer(REQUEST)).rejects.toThrow('bug')
  })

  it('remembers a not-found token for its time and asks the chain again after it', async () => {
    let clock = 0
    const readContract = contractWith({ supports: [INTERFACE_IDS.erc165, INTERFACE_IDS.erc721], tokenUri: reverted })
    const answer = createItemImageService(dependenciesWith({ readContract, now: () => clock }))
    await answer(REQUEST)
    await answer(REQUEST)
    const tokenReads = () => readContract.mock.calls.filter(([, read]) => read.functionName === 'tokenURI').length
    expect(tokenReads()).toBe(1)
    clock = NOT_FOUND_TTL_MS + 1
    await answer(REQUEST)
    expect(tokenReads()).toBe(2)
  })

  it('remembers a detected standard, so the next token of the contract skips detection', async () => {
    const readContract = contractWith({ supports: [INTERFACE_IDS.erc165, INTERFACE_IDS.erc721] })
    const answer = createItemImageService(dependenciesWith({ readContract }))
    await answer(REQUEST)
    const callsBefore = readContract.mock.calls.length
    await answer({ ...REQUEST, tokenNumber: 8n })
    const supportCalls = readContract.mock.calls
      .slice(callsBefore)
      .filter(([, read]) => read.functionName === 'supportsInterface')
    expect(supportCalls).toHaveLength(0)
  })
})

describe('createAnswerCache', () => {
  it('forgets an entry once it expires', () => {
    let clock = 0
    const cache = createAnswerCache<string>({ now: () => clock })
    cache.set('a', 'x', 10)
    clock = 9
    expect(cache.get('a')).toBe('x')
    clock = 10
    expect(cache.get('a')).toBeUndefined()
  })

  it('forgets the oldest entry once full', () => {
    const cache = createAnswerCache<number>({ now: () => 0, maxEntries: 2 })
    cache.set('a', 1, 100)
    cache.set('b', 2, 100)
    cache.set('c', 3, 100)
    expect(cache.get('a')).toBeUndefined()
    expect(cache.get('c')).toBe(3)
  })

  it('moves a re-set entry to the newest place', () => {
    const cache = createAnswerCache<number>({ now: () => 0, maxEntries: 2 })
    cache.set('a', 1, 100)
    cache.set('b', 2, 100)
    cache.set('a', 3, 100)
    cache.set('c', 4, 100)
    expect(cache.get('b')).toBeUndefined()
    expect(cache.get('a')).toBe(3)
  })
})

describe('extension and media type helpers', () => {
  it('reads the picture extension of an address, lowercased, with jpeg as jpg', () => {
    expect(extensionOfAddress('https://x/A.PNG?v=1')).toBe('.png')
    expect(extensionOfAddress('https://x/a.jpeg#frag')).toBe('.jpg')
    expect(extensionOfAddress('ipfs://bafy')).toBeUndefined()
  })

  it('maps media types and extensions both ways for the formats the sanitizer takes', () => {
    expect(extensionOfMediaType('image/svg+xml')).toBe('.svg')
    expect(extensionOfMediaType('image/bmp')).toBeUndefined()
    expect(mediaTypeOfExtension('.webp')).toBe('image/webp')
  })
})
