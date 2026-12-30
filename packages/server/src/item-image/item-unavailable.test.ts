import { describe, expect, it } from 'vitest'
import { REMOTE_IMAGE_SHED } from '../server/image/remote-image'
import { createItemImageService } from './item-image'
import { METADATA_TIMEOUT_MS, TransientFailure } from './item-metadata'
import { NO_DEADLINE } from './deadline'

const metadataUri = `data:application/json;base64,${Buffer.from(
  JSON.stringify({ image: 'https://images.example/a.png' }),
).toString('base64')}`
const collectionRequest = { chainId: 1, address: `0x${'1'.repeat(40)}` as const, tokenNumber: null }

/** A service whose chain says the collection's picture is `contractUri`. */
const serviceFor = ({
  contractUri,
  fetchText = async () => null,
  loadRemote = async () => REMOTE_IMAGE_SHED,
  reasons,
}: {
  contractUri: string
  fetchText?: (uri: string) => Promise<string | null>
  loadRemote?: () => Promise<typeof REMOTE_IMAGE_SHED | null>
  reasons: string[]
}) =>
  createItemImageService({
    readContract: async () => ({ ok: true as const, value: contractUri }),
    readSolanaTokenUri: async () => null,
    fetchText,
    loadRemote,
    sanitizeEmbedded: async () => {
      throw new Error('not reached in these tests')
    },
    reportUnavailable: (reason) => reasons.push(reason),
  })

describe('item picture unavailable answers', () => {
  it('reports why a shed picture is unavailable', async () => {
    const reasons: string[] = []
    const answer = serviceFor({ contractUri: metadataUri, reasons })
    expect(await answer(collectionRequest, NO_DEADLINE)).toEqual({ kind: 'unavailable' })
    expect(reasons).toEqual(['picture shed'])
  })

  it('reports a metadata download that failed for a reason that may pass', async () => {
    const reasons: string[] = []
    const answer = serviceFor({
      contractUri: 'ipfs://bafy-test/1.json',
      fetchText: async () => {
        throw new TransientFailure('metadata request failed')
      },
      reasons,
    })
    expect(await answer(collectionRequest, NO_DEADLINE)).toEqual({ kind: 'unavailable' })
    expect(reasons).toEqual(['metadata request failed'])
  })

  it('gives every chain read the request deadline', async () => {
    const deadline = new AbortController().signal
    const seen: unknown[] = []
    const answer = createItemImageService({
      readContract: async (_chainId, _read, options) => {
        seen.push(options.deadline)
        return { ok: true as const, value: metadataUri }
      },
      fetchText: async () => null,
      loadRemote: async () => REMOTE_IMAGE_SHED,
      sanitizeEmbedded: async () => {
        throw new Error('not reached in these tests')
      },
      readSolanaTokenUri: async () => null,
      reportUnavailable: () => {},
    })
    await answer(collectionRequest, deadline)
    expect(seen).toEqual([deadline])
  })

  it('keeps the metadata window at its old five seconds', () => {
    expect(METADATA_TIMEOUT_MS).toBe(5000)
  })
})
