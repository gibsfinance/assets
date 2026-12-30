import type { NextFunction, Request, Response } from 'express'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { answerItemPicture, getItemImage, getSolanaItemImage } from './item-handlers'

// A PNG signature followed by filler, so the format is read from the bytes.
const PNG_BYTES = Buffer.from('89504e470d0a1a0a6e6f', 'hex')

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  loaderLoad: vi.fn(),
  sanitize: vi.fn(async (request: { bytes: Buffer }) => ({ status: 'sanitized', bytes: request.bytes })),
  gateFull: { value: false },
  placeFree: { value: true },
  fetchMetadataText: vi.fn(),
  metadataAddresses: vi.fn(),
  shed: Symbol('remote-image-shed'),
}))

vi.mock('../../chains', () => ({
  default: () => ({ mainnet: { id: 1, name: 'mainnet', rpcUrls: { default: { http: ['https://rpc.example/key'] } } } }),
}))
vi.mock('../../item-image/chain-reader', () => ({ createChainReader: () => mocks.read }))
const loaderOptionsSeen = vi.hoisted(() => [] as unknown[])

vi.mock('./remote-image', () => ({
  REMOTE_IMAGE_SHED: mocks.shed,
  REMOTE_IMAGE_MAX_BYTES: 512 * 1024,
  createRemoteImageLoader: (options: unknown) => {
    loaderOptionsSeen.push(options)
    return { load: mocks.loaderLoad }
  },
  sharedSanitizer: {
    reserve: () => (mocks.placeFree.value ? { release: () => undefined } : null),
    run: mocks.sanitize,
  },
}))
vi.mock('../../item-image/item-metadata', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../item-image/item-metadata')>()),
  fetchMetadataText: mocks.fetchMetadataText,
}))

vi.mock('../../collect/solana-metadata-image', () => ({ metadataAddressesByMint: mocks.metadataAddresses }))

vi.mock('./concurrency-gate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./concurrency-gate')>()
  return {
    ...actual,
    createConcurrencyGate: () => ({
      run: async <Result>(task: () => Promise<Result>) => (mocks.gateFull.value ? actual.GATE_FULL : task()),
      active: 0,
      waiting: 0,
    }),
  }
})

const storeMocks = vi.hoisted(() => ({ serveStored: vi.fn(), offer: vi.fn() }))
vi.mock('../../item-image/item-store', () => ({ itemStore: () => storeMocks }))

const ADDRESS = '0x0000000000000000000000000000000000000abc'
/** Its standard is detected once per process, so a test that wants "no standard" uses its own address. */
const OTHER_ADDRESS = '0x0000000000000000000000000000000000000def'
const PRIVATE_CALLER = '10.0.0.7'
const PUBLIC_CALLER = '203.0.113.9'

/** A read that answers the ERC-165 probes and the token read as the test sets them. */
const contractAnswers = ({ standard, tokenUri }: { standard: 'erc721' | 'erc1155' | null; tokenUri: unknown }) =>
  mocks.read.mockImplementation(async (read: { functionName: string; args: unknown[] }) => {
    if (read.functionName === 'supportsInterface') {
      const id = read.args[0]
      return {
        ok: true,
        value:
          id === '0x01ffc9a7' || (standard !== null && id === (standard === 'erc721' ? '0x80ac58cd' : '0xd9b67a26')),
      }
    }
    return { ok: true, value: tokenUri }
  })

const svgDocument = `data:application/json;base64,${Buffer.from(JSON.stringify({ image_data: '<svg/>' })).toString('base64')}`

/** A response that records what the handler sent. */
const fakeResponse = () => {
  const headers = new Map<string, string>()
  const response = {
    statusCode: 200,
    body: undefined as unknown,
    headers,
    setHeader(name: string, value: string | number | readonly string[]) {
      headers.set(name.toLowerCase(), String(value))
      return response
    },
    set(name: string, value: string | number | readonly string[]) {
      return response.setHeader(name, value)
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase())
    },
    status(code: number) {
      response.statusCode = code
      return response
    },
    type(value: string) {
      headers.set('content-type', value)
      return response
    },
    json(value: unknown) {
      response.body = value
      return response
    },
    send(value: unknown) {
      response.body = value
      return response
    },
  }
  return response
}

type ItemParams = { chainId: string; address: string; tokenNumber?: string }

const request = (params: ItemParams, remoteAddress = PUBLIC_CALLER) =>
  ({ params, headers: {}, ip: remoteAddress }) as unknown as Request<ItemParams>

/** Run the handler for one request and return what it sent. */
const run = async (params: { chainId: string; address: string; tokenNumber?: string }, remoteAddress?: string) => {
  const res = fakeResponse()
  const next = vi.fn() as unknown as NextFunction
  await getItemImage(request(params, remoteAddress), res as unknown as Response, next)
  return { res, next }
}

beforeEach(() => {
  mocks.read.mockReset()
  mocks.loaderLoad.mockReset()
  mocks.sanitize.mockClear()
  mocks.gateFull.value = false
  mocks.placeFree.value = true
  storeMocks.serveStored.mockReset().mockResolvedValue(null)
  storeMocks.offer.mockReset().mockResolvedValue(undefined)
})

describe('getItemImage', () => {
  it('passes on an address whose chain segment is not a chain id', async () => {
    const { res, next } = await run({ chainId: 'default', address: ADDRESS, tokenNumber: '1' })
    expect(next).toHaveBeenCalledOnce()
    expect(res.body).toBeUndefined()
  })

  it('refuses a malformed address before any chain call', async () => {
    const { res } = await run({ chainId: '1', address: '0x12', tokenNumber: '1' })
    expect(res.statusCode).toBe(400)
    expect(mocks.read).not.toHaveBeenCalled()
  })

  it('refuses a token number that is not an unsigned 256-bit decimal', async () => {
    const { res } = await run({ chainId: '1', address: ADDRESS, tokenNumber: '01' })
    expect(res.statusCode).toBe(400)
    expect(mocks.read).not.toHaveBeenCalled()
  })

  it('answers 404 for a chain id viem does not know', async () => {
    const { res } = await run({ chainId: '987654321', address: ADDRESS, tokenNumber: '1' })
    expect(res.statusCode).toBe(404)
    expect(res.body).toEqual({ error: 'unsupported-chain' })
  })

  it('sends a picture embedded in the token address, with its type and short lifetime', async () => {
    contractAnswers({ standard: 'erc721', tokenUri: svgDocument })
    const { res } = await run({ chainId: 'eip155-1', address: ADDRESS, tokenNumber: '11' })
    expect(res.statusCode).toBe(200)
    expect(res.getHeader('content-type')).toBe('image/svg+xml')
    expect(res.getHeader('cache-control')).toBe('public, max-age=300')
    expect(res.getHeader('x-content-type-options')).toBe('nosniff')
    expect(res.body).toEqual(Buffer.from('<svg/>'))
    expect(mocks.sanitize).toHaveBeenCalledWith({ bytes: Buffer.from('<svg/>'), ext: '.svg' }, expect.any(Function))
  })

  it('downloads the metadata document and the remote picture it names', async () => {
    contractAnswers({ standard: 'erc721', tokenUri: 'https://meta.example/31.json' })
    mocks.fetchMetadataText.mockResolvedValueOnce('{"image":"https://img.example/31.png"}')
    mocks.loaderLoad.mockResolvedValueOnce(PNG_BYTES)
    const { res } = await run({ chainId: 'eip155-1', address: ADDRESS, tokenNumber: '31' })
    expect(res.statusCode).toBe(200)
    expect(res.getHeader('content-type')).toBe('image/png')
    expect(mocks.fetchMetadataText).toHaveBeenCalledWith('https://meta.example/31.json', {
      deadline: expect.any(AbortSignal),
    })
    expect(mocks.loaderLoad).toHaveBeenCalledWith({
      uri: 'https://img.example/31.png',
      ext: '',
      deadline: expect.any(AbortSignal),
    })
  })

  it('answers 503 when the sanitizer fails to run an embedded picture', async () => {
    contractAnswers({ standard: 'erc721', tokenUri: svgDocument })
    mocks.sanitize.mockRejectedValueOnce(new Error('worker failed to start'))
    const { res } = await run({ chainId: 'eip155-1', address: ADDRESS, tokenNumber: '21' })
    expect(res.statusCode).toBe(503)
  })

  it('answers 503 without sanitizing when no sanitizer place is free', async () => {
    contractAnswers({ standard: 'erc721', tokenUri: svgDocument })
    mocks.placeFree.value = false
    const { res } = await run({ chainId: 'eip155-1', address: ADDRESS, tokenNumber: '22' })
    expect(res.statusCode).toBe(503)
    expect(mocks.sanitize).not.toHaveBeenCalled()
  })

  it('answers 404 with no-store for a contract that is not an item contract', async () => {
    contractAnswers({ standard: null, tokenUri: undefined })
    const { res } = await run({ chainId: '1', address: OTHER_ADDRESS, tokenNumber: '12' })
    expect(res.statusCode).toBe(404)
    expect(res.getHeader('cache-control')).toBe('no-store')
    expect(res.body).toEqual({ error: 'not-found', reason: 'not-an-item-contract' })
  })

  it('answers 503 with a retry time when the chain cannot be reached', async () => {
    mocks.read.mockResolvedValue({ ok: false, reason: 'unavailable' })
    const { res } = await run({ chainId: '1', address: ADDRESS, tokenNumber: '13' })
    expect(res.statusCode).toBe(503)
    expect(res.getHeader('retry-after')).toBe('2')
  })

  it('answers 503 when the item gate is full', async () => {
    mocks.gateFull.value = true
    const { res } = await run({ chainId: '1', address: ADDRESS, tokenNumber: '14' })
    expect(res.statusCode).toBe(503)
    expect(mocks.read).not.toHaveBeenCalled()
  })

  it('refuses an item after its per-item budget with 429 and a minute to wait', async () => {
    mocks.read.mockResolvedValue({ ok: false, reason: 'reverted' })
    for (let count = 0; count < 30; count += 1) {
      await run({ chainId: '1', address: ADDRESS, tokenNumber: '15' }, PRIVATE_CALLER)
    }
    const { res } = await run({ chainId: '1', address: ADDRESS, tokenNumber: '15' }, PRIVATE_CALLER)
    expect(res.statusCode).toBe(429)
    expect(res.getHeader('retry-after')).toBe('60')
  })

  it('refuses a public caller after its budget, across items', async () => {
    mocks.read.mockResolvedValue({ ok: false, reason: 'reverted' })
    for (let count = 0; count < 120; count += 1) {
      await run({ chainId: '1', address: ADDRESS, tokenNumber: String(2000 + count) }, '198.51.100.4')
    }
    const { res } = await run({ chainId: '1', address: ADDRESS, tokenNumber: '2200' }, '198.51.100.4')
    expect(res.statusCode).toBe(429)
  })
})

describe('getItemImage collection picture', () => {
  it('sends attribution headers that name the contract and an unknown licence', async () => {
    contractAnswers({ standard: 'erc721', tokenUri: svgDocument })
    const { res } = await run({ chainId: 'eip155-1', address: ADDRESS })
    expect(res.statusCode).toBe(200)
    expect(res.getHeader('x-license')).toBeDefined()
    expect(res.getHeader('x-source-uri')).toContain(ADDRESS)
  })
})

describe('item picture loader caps', () => {
  it('gives rasters 8 MB and vectors the shared 512 KB', () => {
    expect(loaderOptionsSeen).toContainEqual(
      expect.objectContaining({ maxBytes: 8 * 1024 * 1024, vectorMaxBytes: 512 * 1024 }),
    )
  })
})

describe('getItemImage with stored pictures', () => {
  it('sends a stored picture without asking the chain or the metadata', async () => {
    storeMocks.serveStored.mockResolvedValueOnce({ mediaType: 'image/png', bytes: PNG_BYTES })
    const { res } = await run({ chainId: 'eip155-1', address: ADDRESS, tokenNumber: '5' })
    expect(res.statusCode).toBe(200)
    expect(res.getHeader('content-type')).toBe('image/png')
    expect(res.getHeader('cache-control')).toBe('public, max-age=300')
    expect(res.body).toEqual(PNG_BYTES)
    expect(mocks.read).not.toHaveBeenCalled()
    expect(storeMocks.offer).not.toHaveBeenCalled()
  })

  it('offers a proxied picture to the store, and sends it', async () => {
    contractAnswers({ standard: 'erc721', tokenUri: svgDocument })
    const { res } = await run({ chainId: 'eip155-1', address: ADDRESS, tokenNumber: '12' })
    expect(res.statusCode).toBe(200)
    expect(storeMocks.offer).toHaveBeenCalledWith(expect.objectContaining({ chainId: 1, tokenNumber: 12n }), {
      kind: 'image',
      mediaType: 'image/svg+xml',
      bytes: Buffer.from('<svg/>'),
    })
  })

  it('never stores or looks up a collection picture, which has no token number', async () => {
    contractAnswers({ standard: 'erc721', tokenUri: svgDocument })
    const { res } = await run({ chainId: 'eip155-1', address: ADDRESS })
    expect(res.statusCode).toBe(200)
    expect(storeMocks.serveStored).not.toHaveBeenCalled()
    expect(storeMocks.offer).not.toHaveBeenCalled()
  })

  it('does not offer an answer that is not a picture', async () => {
    contractAnswers({ standard: null, tokenUri: undefined })
    const { res } = await run({ chainId: 'eip155-1', address: OTHER_ADDRESS, tokenNumber: '1' })
    expect(res.statusCode).toBe(404)
    expect(storeMocks.offer).not.toHaveBeenCalled()
  })
})

describe('answerItemPicture', () => {
  it('answers unavailable for a chain that has no reader', async () => {
    const request = { chainId: 999_999, address: `0x${'a'.repeat(40)}` as `0x${string}`, tokenNumber: 1n }
    await expect(answerItemPicture(999_999, request)).resolves.toEqual({ kind: 'unavailable' })
  })
})

describe('answerItemPicture with a configured chain', () => {
  it('answers through the chain reader when the chain has one', async () => {
    mocks.read.mockResolvedValue({ ok: false, reason: 'reverted' })
    const request = { chainId: 1, address: `0x${'a'.repeat(40)}` as `0x${string}`, tokenNumber: 1n }
    const answer = await answerItemPicture(1, request)
    expect(mocks.read).toHaveBeenCalled()
    expect(answer).not.toEqual({ kind: 'unavailable' })
  })
})

describe('item gate sizing', () => {
  it('lets one caller load a twelve-picture gallery while another caller still gets in', async () => {
    const { createConcurrencyGate, GATE_FULL, GATE_QUEUE_PER_SLOT } =
      await vi.importActual<typeof import('./concurrency-gate')>('./concurrency-gate')
    const { ITEM_CONCURRENCY, ITEM_PLACES_PER_CALLER, ITEM_RUNNING_PER_CALLER } = await import('./item-handlers')
    const gate = createConcurrencyGate({
      limit: ITEM_CONCURRENCY,
      maxPerKey: ITEM_PLACES_PER_CALLER,
      maxActivePerKey: ITEM_RUNNING_PER_CALLER,
    })
    let release = () => {}
    const blocked = new Promise<void>((resolve) => (release = resolve))
    const gallery = Array.from({ length: 12 }, (_, index) =>
      gate.run(
        async () => {
          await blocked
          return index
        },
        { key: 'gallery-visitor' },
      ),
    )
    // While every gallery picture is still blocked, another caller runs to completion.
    expect(await gate.run(async () => 'other', { key: 'someone-else' })).toBe('other')
    release()
    expect(await Promise.all(gallery)).not.toContain(GATE_FULL)
    // One caller can never hold every place.
    expect(ITEM_PLACES_PER_CALLER).toBeLessThan(ITEM_CONCURRENCY * (1 + GATE_QUEUE_PER_SLOT))
    expect(ITEM_RUNNING_PER_CALLER).toBeLessThan(ITEM_CONCURRENCY)
  })
})

describe('getItemChains', () => {
  it('answers the chain list as JSON, valve-served chains first, with a cache lifetime', async () => {
    const { getItemChains } = await import('./item-handlers')
    const headers: Record<string, string> = {}
    let body: unknown
    const res = {
      setHeader: (name: string, value: string) => (headers[name.toLowerCase()] = value),
      json: (value: unknown) => (body = value),
    } as unknown as Response
    getItemChains({} as Request, res, vi.fn())
    expect(headers['cache-control']).toMatch(/^public, max-age=\d+$/)
    expect(body).toEqual(expect.arrayContaining([{ id: 1, name: 'Ethereum', testnet: false }]))
    expect((body as { id: number }[])[0]?.id).toBe(1)
  })
})

describe('getSolanaItemImage', () => {
  // Three real 32-byte mints, one per test, so each test's answers are not remembered by another.
  const TOKEN_PROGRAM_MINT = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
  const WRAPPED_SOL_MINT = 'So11111111111111111111111111111111111111112'
  const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
  const solanaRequest = (mint: string) =>
    ({ params: { mint }, headers: {}, ip: PUBLIC_CALLER }) as unknown as Request<{ mint: string }>
  const runSolana = async (mint: string) => {
    const res = fakeResponse()
    await getSolanaItemImage(solanaRequest(mint), res as unknown as Response, vi.fn() as unknown as NextFunction)
    return res
  }

  it('refuses a mint that is not 32 bytes of base58, before any RPC call', async () => {
    const res = await runSolana('not-a-mint-0OIl')
    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual({ error: 'invalid-item-address' })
    expect(mocks.metadataAddresses).not.toHaveBeenCalled()
  })

  it('sends the stored copy without asking the RPC or the metadata', async () => {
    storeMocks.serveStored.mockResolvedValueOnce({ mediaType: 'image/png', bytes: PNG_BYTES })
    const res = await runSolana(USDC_MINT)
    expect(res.body).toEqual(PNG_BYTES)
    expect(storeMocks.serveStored).toHaveBeenCalledWith(
      expect.objectContaining({ chainId: 501, tokenNumber: 0n, address: expect.stringMatching(/^0x[0-9a-f]{64}$/) }),
    )
    expect(mocks.metadataAddresses).not.toHaveBeenCalled()
  })

  it('reads the metadata address of the mint, follows its document, and offers the picture to the store', async () => {
    mocks.metadataAddresses.mockResolvedValueOnce(new Map([[TOKEN_PROGRAM_MINT, 'https://meta.example/mint.json']]))
    mocks.fetchMetadataText.mockResolvedValueOnce('{"image":"https://img.example/mint.png"}')
    mocks.loaderLoad.mockResolvedValueOnce(PNG_BYTES)
    const res = await runSolana(TOKEN_PROGRAM_MINT)
    expect(res.statusCode).toBe(200)
    expect(res.getHeader('content-type')).toBe('image/png')
    expect(res.getHeader('cache-control')).toBe('public, max-age=300')
    expect(res.body).toEqual(PNG_BYTES)
    expect(mocks.metadataAddresses).toHaveBeenCalledWith([TOKEN_PROGRAM_MINT], expect.anything(), expect.anything())
    expect(storeMocks.offer).toHaveBeenCalledWith(
      expect.objectContaining({ chainId: 501, tokenNumber: 0n }),
      expect.objectContaining({ kind: 'image', mediaType: 'image/png' }),
    )
  })

  it('answers 404 no-token-metadata for a mint whose record names no metadata', async () => {
    mocks.metadataAddresses.mockResolvedValueOnce(new Map())
    const res = await runSolana(WRAPPED_SOL_MINT)
    expect(res.statusCode).toBe(404)
    expect(res.body).toEqual({ error: 'not-found', reason: 'no-token-metadata' })
  })

  it('answers 503 when the RPC read fails', async () => {
    mocks.metadataAddresses.mockRejectedValueOnce(new Error('rpc down'))
    const res = await runSolana('11111111111111111111111111111111')
    expect(res.statusCode).toBe(503)
    expect(res.getHeader('retry-after')).toBe('2')
  })
})
