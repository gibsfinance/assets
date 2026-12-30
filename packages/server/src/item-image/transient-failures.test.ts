import { describe, expect, it } from 'vitest'
import { createItemImageService, type ItemContractReader } from './item-image'
import { fetchMetadataText } from './item-metadata'

// A PNG signature followed by filler, so the format is read from the bytes.
const PNG_BYTES = Buffer.from('89504e470d0a1a0a6e6f', 'hex')

const ADDRESS = '0x0000000000000000000000000000000000000001' as const
const REQUEST = { chainId: 1, address: ADDRESS, tokenNumber: 7n }
const ERC721_INTERFACE = '0x80ac58cd'
const ERC165_INTERFACE = '0x01ffc9a7'

/** A chain that is an ERC-721 whose token URI is `https://meta.test/7.json`. */
const erc721Chain: ItemContractReader = async (_chainId, read) => {
  if (read.functionName === 'supportsInterface') {
    const id = read.args[0]
    return { ok: true, value: id === ERC165_INTERFACE || id === ERC721_INTERFACE }
  }
  return { ok: true, value: 'https://meta.test/7.json' }
}

const pictureMetadata = JSON.stringify({ image: 'https://img.test/7.png' })

describe('transient failures are not remembered', () => {
  it('answers unavailable for a timed-out metadata download, then answers the picture on the next request', async () => {
    let metadataCalls = 0
    const service = createItemImageService({
      readContract: erc721Chain,
      readSolanaTokenUri: async () => null,
      fetchText: (uri) =>
        fetchMetadataText(uri, {
          fetchImpl: async () => {
            metadataCalls += 1
            if (metadataCalls === 1) throw new DOMException('The operation timed out.', 'TimeoutError')
            return new Response(pictureMetadata)
          },
        }),
      loadRemote: async () => PNG_BYTES,
      sanitizeEmbedded: async () => ({ status: 'unavailable', message: 'unused' }),
      now: () => 0,
    })

    expect(await service(REQUEST)).toEqual({ kind: 'unavailable' })
    expect(await service(REQUEST)).toEqual({ kind: 'image', mediaType: 'image/png', bytes: PNG_BYTES })
    expect(metadataCalls).toBe(2)
  })

  it('does not keep a 429 or 5xx metadata answer as "no picture"', async () => {
    let metadataCalls = 0
    const service = createItemImageService({
      readContract: erc721Chain,
      readSolanaTokenUri: async () => null,
      fetchText: (uri) =>
        fetchMetadataText(uri, {
          fetchImpl: async () => {
            metadataCalls += 1
            return metadataCalls === 1 ? new Response('busy', { status: 429 }) : new Response(pictureMetadata)
          },
        }),
      loadRemote: async () => PNG_BYTES,
      sanitizeEmbedded: async () => ({ status: 'unavailable', message: 'unused' }),
      now: () => 0,
    })

    expect(await service(REQUEST)).toEqual({ kind: 'unavailable' })
    expect((await service(REQUEST)).kind).toBe('image')
  })

  it('keeps a definite "no picture" answer, so a repeat asks nothing of the metadata host', async () => {
    let metadataCalls = 0
    const service = createItemImageService({
      readContract: erc721Chain,
      readSolanaTokenUri: async () => null,
      fetchText: (uri) =>
        fetchMetadataText(uri, {
          fetchImpl: async () => {
            metadataCalls += 1
            return new Response('gone', { status: 404 })
          },
        }),
      loadRemote: async () => Buffer.from('unused'),
      sanitizeEmbedded: async () => ({ status: 'unavailable', message: 'unused' }),
      now: () => 0,
    })

    expect(await service(REQUEST)).toEqual({ kind: 'not-found', reason: 'no-picture' })
    expect(await service(REQUEST)).toEqual({ kind: 'not-found', reason: 'no-picture' })
    expect(metadataCalls).toBe(1)
  })
})
