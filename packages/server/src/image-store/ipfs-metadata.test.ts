import { rawCidFromSha256 } from '../ipfs/cid'
import { hashBytes } from './hash'
import { describe, expect, it } from 'vitest'
import { createPinningClient } from './ipfs'

/** Records each request body, and answers as Pinata does with the content identifier. */
const recordingFetch = (bodies: FormData[]) =>
  (async (_url: string | URL | Request, init?: RequestInit) => {
    bodies.push(init?.body as FormData)
    return new Response(JSON.stringify({ IpfsHash: RAW_CID_OF_TWO_BYTES }), { status: 200 })
  }) as never

/** Pinata answers a one-block file with its raw identifier, so the stub answers with the one for [1, 2]. */
const RAW_CID_OF_TWO_BYTES = rawCidFromSha256(hashBytes(new Uint8Array([1, 2])))

describe('Pinata pinning metadata', () => {
  it('sends the name as pinataMetadata, and asks for CIDv1', async () => {
    const bodies: FormData[] = []
    const client = createPinningClient({
      flavor: 'pinata',
      apiUrl: 'https://api.example.test',
      token: 'token',
      fetch: recordingFetch(bodies),
      retries: 0,
    })
    const name = 'gib list example/main abcdef123456'
    expect(await client.add(new Uint8Array([1, 2]), { name })).toBe(RAW_CID_OF_TWO_BYTES)
    expect(bodies[0].get('pinataMetadata')).toBe(JSON.stringify({ name }))
    expect(JSON.parse(String(bodies[0].get('pinataOptions')))).toEqual({ cidVersion: 1 })
  })

  it('sends no metadata when no name is given', async () => {
    const bodies: FormData[] = []
    const client = createPinningClient({
      flavor: 'pinata',
      apiUrl: 'https://api.example.test',
      token: 'token',
      fetch: recordingFetch(bodies),
      retries: 0,
    })
    await client.add(new Uint8Array([1, 2]))
    expect(bodies[0].get('pinataMetadata')).toBeNull()
  })
})
