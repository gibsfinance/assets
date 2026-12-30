import { describe, expect, it } from 'vitest'
import { createItemImageService, type ItemContractReader } from './item-image'

const ADDRESS = '0x0000000000000000000000000000000000000002' as const
const REQUEST = { chainId: 1, address: ADDRESS, tokenNumber: 1n }
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])

/** An ERC-721 whose token URI is `tokenUri`. */
const erc721With =
  (tokenUri: string): ItemContractReader =>
  async (_chainId, read) =>
    read.functionName === 'supportsInterface'
      ? {
          ok: true,
          value:
            read.args[0] !== '0xffffffff' &&
            read.args[0] !== '0x0000' &&
            read.args[0] !== undefined &&
            (read.args[0] === '0x01ffc9a7' || read.args[0] === '0x80ac58cd'),
        }
      : { ok: true, value: tokenUri }

describe('item picture format comes from the bytes', () => {
  it('names a JPEG as a JPEG even when the address says .png', async () => {
    const service = createItemImageService({
      readContract: erc721With('data:application/json,' + encodeURIComponent('{"image":"https://img.test/a.png"}')),
      readSolanaTokenUri: async () => null,
      fetchText: async () => null,
      loadRemote: async () => JPEG,
      sanitizeEmbedded: async () => ({ status: 'unavailable', message: 'unused' }),
      now: () => 0,
    })
    expect(await service(REQUEST)).toEqual({ kind: 'image', mediaType: 'image/jpeg', bytes: JPEG })
  })

  it('loads a picture whose address has no extension', async () => {
    const service = createItemImageService({
      readContract: erc721With('data:application/json,' + encodeURIComponent('{"image":"https://img.test/picture"}')),
      readSolanaTokenUri: async () => null,
      fetchText: async () => null,
      loadRemote: async () => JPEG,
      sanitizeEmbedded: async () => ({ status: 'unavailable', message: 'unused' }),
      now: () => 0,
    })
    expect((await service(REQUEST)).kind).toBe('image')
  })

  it('refuses an embedded picture whose sanitized bytes name no supported type', async () => {
    const svg = `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`
    const service = createItemImageService({
      readContract: erc721With(`data:application/json,${encodeURIComponent(JSON.stringify({ image: svg }))}`),
      readSolanaTokenUri: async () => null,
      fetchText: async () => null,
      loadRemote: async () => null,
      sanitizeEmbedded: async () => ({ status: 'sanitized', bytes: Buffer.from('not a picture') }),
      now: () => 0,
    })
    expect(await service(REQUEST)).toEqual({ kind: 'not-found', reason: 'unsupported-picture-type' })
  })
})
