import { describe, expect, it } from 'vitest'
import {
  BATCH_METADATA_UPDATE_TOPIC,
  blockRanges,
  chunks,
  INVALIDATION_BATCH_LIMIT,
  invalidationFromLog,
  invalidationsFor,
  METADATA_UPDATE_TOPIC,
  URI_TOPIC,
} from './invalidation-events'

const CONTRACT = '0x00000000000000000000000000000000000000AB'
const word = (value: number | bigint) => value.toString(16).padStart(64, '0')
const log = (topics: string[], data = '0x') => ({ address: CONTRACT, topics, data: `0x${data}` })

describe('event topics', () => {
  it('are the signature hashes the EIPs name', () => {
    expect(METADATA_UPDATE_TOPIC).toBe('0xf8e1a15aba9398e019f0b49df1a4fde98ee17ae345cb5f6b5e2c27f5033e8ce7')
    expect(URI_TOPIC).toBe('0x6bb7ff708619ba0610cba295a58592e0451dee2622938c8755667688daf3529b')
  })
})

describe('invalidationFromLog', () => {
  it('forgets the one token an MetadataUpdate names, lowercasing the contract', () => {
    expect(invalidationFromLog(log([METADATA_UPDATE_TOPIC], word(7)))).toEqual({
      contract: CONTRACT.toLowerCase(),
      tokenNumbers: [7n],
    })
  })

  it('forgets every token in a BatchMetadataUpdate range, both ends included', () => {
    expect(invalidationFromLog(log([BATCH_METADATA_UPDATE_TOPIC], word(5) + word(7)))?.tokenNumbers).toEqual([
      5n,
      6n,
      7n,
    ])
  })

  it('forgets the whole contract for a batch over the limit, and for a reversed range', () => {
    const wide = word(0) + word(INVALIDATION_BATCH_LIMIT)
    expect(invalidationFromLog(log([BATCH_METADATA_UPDATE_TOPIC], wide))?.tokenNumbers).toBeNull()
    expect(invalidationFromLog(log([BATCH_METADATA_UPDATE_TOPIC], word(9) + word(3)))?.tokenNumbers).toBeNull()
  })

  it('reads an ERC-1155 URI id from its indexed second topic', () => {
    const id = word(42)
    expect(invalidationFromLog(log([URI_TOPIC, `0x${id}`], word(0)))?.tokenNumbers).toEqual([42n])
  })

  it('forgets the whole contract when a log is too short to read its numbers', () => {
    expect(invalidationFromLog(log([METADATA_UPDATE_TOPIC], '07'))?.tokenNumbers).toBeNull()
    expect(invalidationFromLog(log([BATCH_METADATA_UPDATE_TOPIC], word(1)))?.tokenNumbers).toBeNull()
    expect(invalidationFromLog(log([URI_TOPIC]))?.tokenNumbers).toBeNull()
  })

  it('reads nothing from an event it does not handle', () => {
    expect(invalidationFromLog(log(['0x00'], word(1)))).toBeNull()
    expect(invalidationFromLog(log([]))).toBeNull()
  })
})

describe('invalidationsFor', () => {
  it('keeps only the logs from contracts with stored items', () => {
    const other = { ...log([METADATA_UPDATE_TOPIC], word(1)), address: '0x0000000000000000000000000000000000000001' }
    const stored = new Set([CONTRACT.toLowerCase()])
    expect(invalidationsFor([log([METADATA_UPDATE_TOPIC], word(1)), other], stored)).toEqual([
      { contract: CONTRACT.toLowerCase(), tokenNumbers: [1n] },
    ])
  })
})

describe('blockRanges and chunks', () => {
  it('splits an inclusive span into ranges of at most the size, and an empty span into none', () => {
    expect(blockRanges(1, 2500, 1000)).toEqual([
      { fromBlock: 1, toBlock: 1000 },
      { fromBlock: 1001, toBlock: 2000 },
      { fromBlock: 2001, toBlock: 2500 },
    ])
    expect(blockRanges(5, 4, 1000)).toEqual([])
  })

  it('splits a list into pieces of at most the size', () => {
    expect(chunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(chunks([], 2)).toEqual([])
  })
})
