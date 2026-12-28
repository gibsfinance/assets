import { describe, expect, it } from 'vitest'
import {
  fetchMetadataText,
  METADATA_MAX_BYTES,
  resolveItemImageSource,
  substituteErc1155Id,
  TransientFailure,
} from './item-metadata'

const noFetch = async () => {
  throw new Error('no fetch expected')
}

const documentUri = (document: unknown) =>
  `data:application/json;base64,${Buffer.from(JSON.stringify(document)).toString('base64')}`

describe('substituteErc1155Id', () => {
  it('writes the id as 64 lowercase hexadecimal characters with no 0x', () => {
    expect(substituteErc1155Id('https://x/{id}.json', 255n)).toBe(`https://x/${'0'.repeat(62)}ff.json`)
  })

  it('replaces every placeholder and leaves other text alone', () => {
    const result = substituteErc1155Id('a/{id}/b/{id}', 1n)
    expect(result).toBe(`a/${'0'.repeat(63)}1/b/${'0'.repeat(63)}1`)
  })
})

describe('fetchMetadataText', () => {
  it('returns the text of a successful response', async () => {
    const fetchImpl = async () => new Response('{"name":"x"}')
    expect(await fetchMetadataText('https://x/1', { fetchImpl })).toBe('{"name":"x"}')
  })

  it('returns null for an unsuccessful response', async () => {
    const fetchImpl = async () => new Response('gone', { status: 404 })
    expect(await fetchMetadataText('https://x/1', { fetchImpl })).toBeNull()
  })

  it('returns null for a document over the size cap', async () => {
    const fetchImpl = async () => new Response('a'.repeat(METADATA_MAX_BYTES + 1))
    expect(await fetchMetadataText('https://x/1', { fetchImpl })).toBeNull()
  })

  it('throws TransientFailure when the request fails, so the failure is not kept', async () => {
    const fetchImpl = async () => {
      throw new Error('refused')
    }
    await expect(fetchMetadataText('https://x/1', { fetchImpl })).rejects.toBeInstanceOf(TransientFailure)
  })

  it.each([429, 500, 503])('throws TransientFailure when the answer is %i', async (status) => {
    const fetchImpl = async () => new Response('busy', { status })
    await expect(fetchMetadataText('https://x/1', { fetchImpl })).rejects.toBeInstanceOf(TransientFailure)
  })

  it('throws TransientFailure when the body breaks off', async () => {
    const fetchImpl = async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(new Error('reset'))
          },
        }),
      )
    await expect(fetchMetadataText('https://x/1', { fetchImpl })).rejects.toBeInstanceOf(TransientFailure)
  })
})

describe('resolveItemImageSource', () => {
  const fetchText = async (text: string) => async () => text

  it('reads an image address from a metadata document', async () => {
    const source = await resolveItemImageSource('https://x/1', {
      fetchText: await fetchText('{"image":"https://img.example/1.png"}'),
    })
    expect(source).toEqual({ kind: 'remote', uri: 'https://img.example/1.png' })
  })

  it('reads an ipfs address as a remote source', async () => {
    const source = await resolveItemImageSource('https://x/1', {
      fetchText: await fetchText('{"image":"ipfs://bafy/1.png"}'),
    })
    expect(source).toEqual({ kind: 'remote', uri: 'ipfs://bafy/1.png' })
  })

  it('reads a data address in the image field as embedded bytes', async () => {
    const image = `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`
    const source = await resolveItemImageSource(documentUri({ image }), { fetchText: noFetch })
    expect(source).toEqual({ kind: 'embedded', mediaType: 'image/svg+xml', bytes: Buffer.from('<svg/>') })
  })

  it('refuses a data address in the image field that is malformed', async () => {
    expect(
      await resolveItemImageSource(documentUri({ image: 'data:image/png;base64' }), { fetchText: noFetch }),
    ).toBeNull()
  })

  it('reads raw SVG in image_data as embedded bytes', async () => {
    const source = await resolveItemImageSource(documentUri({ image_data: '<svg/>' }), { fetchText: noFetch })
    expect(source).toEqual({ kind: 'embedded', mediaType: 'image/svg+xml', bytes: Buffer.from('<svg/>') })
  })

  it('reads an image_data data address when image is absent', async () => {
    const imageData = `data:image/png;base64,${Buffer.from('png').toString('base64')}`
    const source = await resolveItemImageSource(documentUri({ image_data: imageData }), { fetchText: noFetch })
    expect(source).toEqual({ kind: 'embedded', mediaType: 'image/png', bytes: Buffer.from('png') })
  })

  it('uses animation_url only when it names an image file', async () => {
    const image = await resolveItemImageSource(documentUri({ animation_url: 'https://x/a.webp?v=2' }), {
      fetchText: noFetch,
    })
    expect(image).toEqual({ kind: 'remote', uri: 'https://x/a.webp?v=2' })
    const video = await resolveItemImageSource(documentUri({ animation_url: 'https://x/a.mp4' }), {
      fetchText: noFetch,
    })
    expect(video).toBeNull()
  })

  it('refuses a picture address that is neither data, markup, nor an http or ipfs address', async () => {
    expect(await resolveItemImageSource(documentUri({ image: '/relative.png' }), { fetchText: noFetch })).toBeNull()
  })

  it('returns null when the document has no picture, is not an object, or is not JSON', async () => {
    expect(await resolveItemImageSource(documentUri({ name: 'x', image: '' }), { fetchText: noFetch })).toBeNull()
    expect(await resolveItemImageSource(documentUri([1, 2]), { fetchText: noFetch })).toBeNull()
    expect(await resolveItemImageSource(documentUri(null), { fetchText: noFetch })).toBeNull()
    expect(await resolveItemImageSource('data:application/json,not json', { fetchText: noFetch })).toBeNull()
  })

  it('returns null for a malformed data token address', async () => {
    expect(await resolveItemImageSource('data:application/json;base64', { fetchText: noFetch })).toBeNull()
  })

  it('returns null when the metadata cannot be read', async () => {
    expect(await resolveItemImageSource('https://x/1', { fetchText: async () => null })).toBeNull()
  })

  it('reads a metadata document named by an address', async () => {
    const fetchText = async (uri: string) => (uri === 'https://x/1' ? '{"image":"https://img/1.png"}' : null)
    expect(await resolveItemImageSource('https://x/1', { fetchText })).toEqual({
      kind: 'remote',
      uri: 'https://img/1.png',
    })
  })
})
