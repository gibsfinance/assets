import { describe, expect, it, vi } from 'vitest'
import { REMOTE_IMAGE_SHED } from '../server/image/remote-image'
import type { ContractRead, ContractReadOutcome } from './chain-reader'
import {
  createAnswerCache,
  createItemImageService,
  NO_CONTRACT_READER,
  EMBEDDED_PICTURE_TTL_MS,
  type ItemImageDependencies,
  type ItemImageRequest,
  NOT_FOUND_TTL_MS,
} from './item-image'
import { INTERFACE_IDS } from './standards'
import { TransientFailure } from './item-metadata'

// A PNG signature followed by filler, so the format is read from the bytes.
const PNG_BYTES = Buffer.from('89504e470d0a1a0a6e6f', 'hex')

const ok = (value: unknown): ContractReadOutcome => ({ ok: true, value })
const reverted: ContractReadOutcome = { ok: false, reason: 'reverted' }
const unavailable: ContractReadOutcome = { ok: false, reason: 'unavailable' }

const REQUEST: ItemImageRequest = { chainId: 1, address: '0x0000000000000000000000000000000000000001', tokenNumber: 7n }

/** A contract that supports the listed interface ids and answers `tokenURI` or `uri` as given. */
const contractWith = ({
  supports = [INTERFACE_IDS.erc165],
  tokenUri = ok('https://meta.example/7.json'),
  supportsOutcome,
  decimals = reverted,
  ownerOf,
}: {
  supports?: string[]
  tokenUri?: ContractReadOutcome
  supportsOutcome?: ContractReadOutcome
  decimals?: ContractReadOutcome
  ownerOf?: ContractReadOutcome
}) =>
  vi.fn(async (_chainId: number, read: ContractRead): Promise<ContractReadOutcome> => {
    if (read.functionName === 'supportsInterface') {
      if (supportsOutcome) return supportsOutcome
      return ok(supports.includes(read.args[0] as string))
    }
    if (read.functionName === 'decimals') return decimals
    if (read.functionName === 'ownerOf' && ownerOf) return ownerOf
    return tokenUri
  })

const documentUri = (document: unknown) =>
  `data:application/json;base64,${Buffer.from(JSON.stringify(document)).toString('base64')}`

const dependenciesWith = (overrides: Partial<ItemImageDependencies> = {}): ItemImageDependencies => ({
  readContract: contractWith({ supports: [INTERFACE_IDS.erc165, INTERFACE_IDS.erc721] }),
  fetchText: async () => '{"image":"https://img.example/7.png"}',
  loadRemote: async () => PNG_BYTES,
  sanitizeEmbedded: async (bytes) => ({ status: 'sanitized', bytes }),
  readSolanaTokenUri: async () => null,
  now: () => 0,
  ...overrides,
})

describe('createItemImageService', () => {
  it('serves a remote picture of an ERC-721 token, with its media type', async () => {
    const loadRemote = vi.fn(async () => PNG_BYTES)
    const answer = createItemImageService(dependenciesWith({ loadRemote }))
    expect(await answer(REQUEST)).toEqual({ kind: 'image', mediaType: 'image/png', bytes: PNG_BYTES })
    expect(loadRemote).toHaveBeenCalledWith({
      uri: 'https://img.example/7.png',
      ext: '',
      deadline: expect.any(AbortSignal),
    })
  })

  it('substitutes the id into an ERC-1155 URI before reading it', async () => {
    const readContract = contractWith({
      supports: [INTERFACE_IDS.erc165, INTERFACE_IDS.erc1155],
      tokenUri: ok('https://meta/{id}.json'),
    })
    const fetchText = vi.fn(async () => '{"image":"https://img/7.png"}')
    const answer = createItemImageService(dependenciesWith({ readContract, fetchText }))
    await answer(REQUEST)
    expect(fetchText).toHaveBeenCalledWith(`https://meta/${'0'.repeat(63)}7.json`, {
      deadline: expect.any(AbortSignal),
    })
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
    const svg = `data:image/svg+xml;base64,${Buffer.from('<svg bad/>').toString('base64')}`
    const readContract = contractWith({
      supports: [INTERFACE_IDS.erc165, INTERFACE_IDS.erc721],
      tokenUri: ok(documentUri({ image: svg })),
    })
    const sanitizeEmbedded = async () => ({ status: 'refused' as const, message: 'refused' })
    const answer = createItemImageService(dependenciesWith({ readContract, sanitizeEmbedded }))
    expect(await answer(REQUEST)).toEqual({ kind: 'not-found', reason: 'refused-picture' })
  })

  it('treats a sanitizer cut-off like a refusal', async () => {
    const svg = `data:image/svg+xml;base64,${Buffer.from('<svg slow/>').toString('base64')}`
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
    const svg = `data:image/svg+xml;base64,${Buffer.from('<svg busy/>').toString('base64')}`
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

  it('refuses a remote picture whose bytes name no supported type', async () => {
    const fetchText = async () => '{"image":"https://img.example/7"}'
    const loadRemote = async () => Buffer.from('BM\x00\x00')
    expect(await createItemImageService(dependenciesWith({ fetchText, loadRemote }))(REQUEST)).toEqual({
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
    const readContract = contractWith({ supports: [], tokenUri: reverted })
    const answer = createItemImageService(dependenciesWith({ readContract }))
    expect(await answer(REQUEST)).toEqual({ kind: 'not-found', reason: 'not-an-item-contract' })
    expect(readContract.mock.calls.map(([, read]) => read.args)).not.toContainEqual([7n])
  })

  it('serves a contract from before ERC-165 as ERC-721 when it answers for token one, as Aavegotchi does', async () => {
    const readContract = contractWith({ supports: [INTERFACE_IDS.erc165], tokenUri: ok('https://meta.example/7.json') })
    expect(await createItemImageService(dependenciesWith({ readContract }))(REQUEST)).toEqual({
      kind: 'image',
      mediaType: 'image/png',
      bytes: PNG_BYTES,
    })
  })

  it('treats a contract that reverts on supportsInterface as not an item contract when token one does not answer', async () => {
    const readContract = contractWith({ supportsOutcome: reverted, tokenUri: reverted })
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

  it('answers no-token-metadata when tokenURI reverts but the token has an owner', async () => {
    const readContract = contractWith({
      supports: [INTERFACE_IDS.erc165, INTERFACE_IDS.erc721],
      tokenUri: reverted,
      ownerOf: ok('0x49960769Aa50b533aa628AcDAa054bD5263d0d42'),
    })
    expect(await createItemImageService(dependenciesWith({ readContract }))(REQUEST)).toEqual({
      kind: 'not-found',
      reason: 'no-token-metadata',
    })
    expect(readContract).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ functionName: 'ownerOf', args: [7n] }),
      expect.anything(),
    )
  })

  it('answers no-such-token for an ERC-1155 token whose uri reverts, without asking for an owner', async () => {
    const readContract = contractWith({ supports: [INTERFACE_IDS.erc165, INTERFACE_IDS.erc1155], tokenUri: reverted })
    expect(await createItemImageService(dependenciesWith({ readContract }))(REQUEST)).toEqual({
      kind: 'not-found',
      reason: 'no-such-token',
    })
    expect(readContract).not.toHaveBeenCalledWith(
      1,
      expect.objectContaining({ functionName: 'ownerOf' }),
      expect.anything(),
    )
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

describe('createItemImageService, standards and collection pictures', () => {
  const pngDataUri = `data:image/png;base64,${PNG_BYTES.toString('base64')}`

  it('serves an ERC-404 token whose tokenURI is a plain-text data document', async () => {
    const plain = `data:application/json;utf8,${JSON.stringify({ image: pngDataUri })}`
    const readContract = contractWith({ supports: [], decimals: ok(18), tokenUri: ok(plain) })
    const answer = await createItemImageService(dependenciesWith({ readContract }))(REQUEST)
    expect(answer).toMatchObject({ kind: 'image', mediaType: 'image/png' })
  })

  it('does not serve a plain ERC-20 as ERC-404: decimals answers, but token 1 answers neither ownerOf nor tokenURI', async () => {
    const readContract = contractWith({ supports: [], decimals: ok(18), tokenUri: reverted })
    const answer = await createItemImageService(dependenciesWith({ readContract }))(REQUEST)
    expect(answer.kind).not.toBe('image')
  })

  it('serves an ERC-3525 token through tokenURI', async () => {
    const readContract = contractWith({
      supports: [INTERFACE_IDS.erc165, INTERFACE_IDS.erc3525],
      tokenUri: ok(documentUri({ image: pngDataUri })),
    })
    const answer = await createItemImageService(dependenciesWith({ readContract }))(REQUEST)
    expect(answer).toMatchObject({ kind: 'image' })
  })

  it('serves an ERC-6909 token through tokenURI', async () => {
    const readContract = contractWith({
      supports: [INTERFACE_IDS.erc165, INTERFACE_IDS.erc6909],
      tokenUri: ok(documentUri({ image: pngDataUri })),
    })
    const answer = await createItemImageService(dependenciesWith({ readContract }))(REQUEST)
    expect(answer).toMatchObject({ kind: 'image' })
  })

  it('serves the collection picture from contractURI when the request has no token number', async () => {
    const readContract = vi.fn(async (_chainId: number, read: ContractRead) =>
      read.functionName === 'contractURI' ? ok(documentUri({ image: pngDataUri })) : reverted,
    )
    const answer = await createItemImageService(dependenciesWith({ readContract }))({ ...REQUEST, tokenNumber: null })
    expect(answer).toMatchObject({ kind: 'image', mediaType: 'image/png' })
  })

  it('answers no-collection-picture when contractURI reverts', async () => {
    const readContract = contractWith({ tokenUri: reverted })
    const answer = await createItemImageService(dependenciesWith({ readContract }))({ ...REQUEST, tokenNumber: null })
    expect(answer).toEqual({ kind: 'not-found', reason: 'no-collection-picture' })
  })

  it('remembers a refused remote picture, so the loader is asked once', async () => {
    const loadRemote = vi.fn(async () => null)
    const answer = createItemImageService(dependenciesWith({ loadRemote }))
    expect(await answer(REQUEST)).toEqual({ kind: 'not-found', reason: 'refused-picture' })
    expect(await answer(REQUEST)).toEqual({ kind: 'not-found', reason: 'refused-picture' })
    expect(loadRemote).toHaveBeenCalledTimes(1)
  })

  it('does not remember a shed remote picture, so the next request tries again', async () => {
    const loadRemote = vi.fn(async () => REMOTE_IMAGE_SHED as Buffer | null | typeof REMOTE_IMAGE_SHED)
    const answer = createItemImageService(dependenciesWith({ loadRemote }))
    expect(await answer(REQUEST)).toEqual({ kind: 'unavailable' })
    expect(await answer(REQUEST)).toEqual({ kind: 'unavailable' })
    expect(loadRemote).toHaveBeenCalledTimes(2)
  })
})

describe('Solana items', () => {
  const MINT_ADDRESS = `0x${'01'.repeat(32)}` as const
  const SOLANA_REQUEST: ItemImageRequest = { chainId: 501, address: MINT_ADDRESS, tokenNumber: 0n }

  it('answers the picture named by the metadata the RPC gives, and never reads a contract', async () => {
    const readSolanaTokenUri = vi.fn(async () => 'https://meta.example/mint.json')
    const readContract = vi.fn(async () => ok('unused'))
    const fetchText = vi.fn(async () => '{"image":"https://img.example/mint.png"}')
    const answer = createItemImageService(dependenciesWith({ readSolanaTokenUri, readContract, fetchText }))
    expect(await answer(SOLANA_REQUEST)).toEqual({ kind: 'image', mediaType: 'image/png', bytes: PNG_BYTES })
    expect(readSolanaTokenUri).toHaveBeenCalledWith(MINT_ADDRESS, { deadline: expect.any(AbortSignal) })
    expect(fetchText).toHaveBeenCalledWith('https://meta.example/mint.json', { deadline: expect.any(AbortSignal) })
    expect(readContract).not.toHaveBeenCalled()
  })

  it('remembers a mint that names no metadata, so the RPC is asked once', async () => {
    const readSolanaTokenUri = vi.fn(async () => null)
    const answer = createItemImageService(dependenciesWith({ readSolanaTokenUri }))
    expect(await answer(SOLANA_REQUEST)).toEqual({ kind: 'not-found', reason: 'no-token-metadata' })
    expect(await answer(SOLANA_REQUEST)).toEqual({ kind: 'not-found', reason: 'no-token-metadata' })
    expect(readSolanaTokenUri).toHaveBeenCalledTimes(1)
  })

  it('answers unavailable, and remembers nothing, when the RPC read fails', async () => {
    const readSolanaTokenUri = vi.fn(async () => {
      throw new TransientFailure('solana read failed')
    })
    const answer = createItemImageService(dependenciesWith({ readSolanaTokenUri }))
    expect(await answer(SOLANA_REQUEST)).toEqual({ kind: 'unavailable' })
    expect(await answer(SOLANA_REQUEST)).toEqual({ kind: 'unavailable' })
    expect(readSolanaTokenUri).toHaveBeenCalledTimes(2)
  })

  it('answers unavailable from the placeholder contract reader, which no Solana request should reach', async () => {
    expect(
      await NO_CONTRACT_READER(
        501,
        { address: MINT_ADDRESS, abi: [], functionName: 'x', args: [] },
        { deadline: AbortSignal.timeout(1000) },
      ),
    ).toEqual({ ok: false, reason: 'unavailable' })
  })
})

describe('known pre-standard collections', () => {
  const PUNK_ADDRESS = '0xb47e3cd837ddf8e4c57f05d70ab865de6e193bbb'
  const PUNK_REQUEST: ItemImageRequest = { chainId: 1, address: PUNK_ADDRESS, tokenNumber: 1n }
  const PUNK_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="1" height="1"/></svg>'

  /** A chain whose `punkImageSvg` answers `value` and whose other calls revert. */
  const punkReader = (value: ContractReadOutcome) =>
    vi.fn(async (_chainId: number, read: ContractRead): Promise<ContractReadOutcome> =>
      read.functionName === 'punkImageSvg' ? value : reverted,
    )

  it('serves a punk as the SVG its data contract gives, through the embedded-picture sanitizer', async () => {
    const readContract = punkReader(ok(`data:image/svg+xml;utf8,${PUNK_SVG}`))
    const sanitizeEmbedded = vi.fn(async (bytes: Buffer) => ({ status: 'sanitized' as const, bytes }))
    const answer = createItemImageService(dependenciesWith({ readContract, sanitizeEmbedded }))
    expect(await answer(PUNK_REQUEST)).toEqual({
      kind: 'image',
      mediaType: 'image/svg+xml',
      bytes: Buffer.from(PUNK_SVG),
    })
    expect(sanitizeEmbedded).toHaveBeenCalledWith(Buffer.from(PUNK_SVG), '.svg')
    expect(readContract).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ functionName: 'punkImageSvg', args: [1n] }),
      expect.anything(),
    )
  })

  it('decodes a percent-encoded punk picture before sanitizing it', async () => {
    const encoded = 'data:image/svg+xml;utf8,%3Csvg%20viewBox%3D%220%200%2024%2024%22%3E%3C%2Fsvg%3E'
    const sanitizeEmbedded = vi.fn(async (bytes: Buffer) => ({ status: 'sanitized' as const, bytes }))
    const answer = createItemImageService(dependenciesWith({ readContract: punkReader(ok(encoded)), sanitizeEmbedded }))
    await answer(PUNK_REQUEST)
    expect(sanitizeEmbedded).toHaveBeenCalledWith(Buffer.from('<svg viewBox="0 0 24 24"></svg>'), '.svg')
  })

  it('answers no-such-token for a number outside 0 to 9999, without reading the chain', async () => {
    const readContract = punkReader(ok(''))
    const answer = createItemImageService(dependenciesWith({ readContract }))
    expect(await answer({ ...PUNK_REQUEST, tokenNumber: 10000n })).toEqual({
      kind: 'not-found',
      reason: 'no-such-token',
    })
    expect(readContract).not.toHaveBeenCalled()
  })

  it('answers no-picture when the data contract refuses the read', async () => {
    const answer = createItemImageService(dependenciesWith({ readContract: punkReader(reverted) }))
    expect(await answer(PUNK_REQUEST)).toEqual({ kind: 'not-found', reason: 'no-picture' })
  })

  it('answers unavailable when the chain cannot be reached', async () => {
    const answer = createItemImageService(dependenciesWith({ readContract: punkReader(unavailable) }))
    expect(await answer(PUNK_REQUEST)).toEqual({ kind: 'unavailable' })
  })

  it('refuses a punk picture that is not a data address', async () => {
    const answer = createItemImageService(dependenciesWith({ readContract: punkReader(ok('ipfs://svg')) }))
    expect(await answer(PUNK_REQUEST)).toEqual({ kind: 'not-found', reason: 'refused-picture' })
  })

  it('refuses a punk picture the sanitizer rejects', async () => {
    const sanitizeEmbedded = vi.fn(async () => ({ status: 'refused' as const, message: 'refused' }))
    const answer = createItemImageService(
      dependenciesWith({ readContract: punkReader(ok(`data:image/svg+xml;utf8,${PUNK_SVG}`)), sanitizeEmbedded }),
    )
    expect(await answer(PUNK_REQUEST)).toEqual({ kind: 'not-found', reason: 'refused-picture' })
  })
})
