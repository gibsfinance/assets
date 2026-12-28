import { describe, expect, it } from 'vitest'
import {
  createAnswerCache,
  createEmbeddedPictureCache,
  EMBEDDED_PICTURE_CACHE_MAX_BYTES,
  EMBEDDED_PICTURE_CACHE_MAX_ENTRIES,
} from './item-image'

describe('createAnswerCache limits', () => {
  it('evicts the oldest entries once the entry cap is passed', () => {
    const cache = createAnswerCache<string>({ now: () => 0, maxEntries: 2 })
    cache.set('a', 'A', 1000)
    cache.set('b', 'B', 1000)
    cache.set('c', 'C', 1000)
    expect(cache.get('a')).toBeUndefined()
    expect(cache.get('b')).toBe('B')
    expect(cache.get('c')).toBe('C')
  })

  it('evicts the oldest entries once the byte cap is passed', () => {
    const cache = createAnswerCache<Buffer>({ now: () => 0, maxBytes: 10, sizeOf: (value) => value.length })
    cache.set('a', Buffer.alloc(4), 1000)
    cache.set('b', Buffer.alloc(4), 1000)
    cache.set('c', Buffer.alloc(4), 1000)
    expect(cache.get('a')).toBeUndefined()
    expect(cache.get('b')).toBeDefined()
    expect(cache.get('c')).toBeDefined()
  })

  it('drops expired entries on write, so their bytes come back before the cap is reached', () => {
    let time = 0
    const cache = createAnswerCache<Buffer>({ now: () => time, maxBytes: 10, sizeOf: (value) => value.length })
    cache.set('old', Buffer.alloc(8), 100)
    time = 200
    cache.set('new', Buffer.alloc(8), 100)
    expect(cache.get('new')).toBeDefined()
    cache.set('newer', Buffer.alloc(8), 100)
    expect(cache.get('new')).toBeUndefined()
    expect(cache.get('newer')).toBeDefined()
  })

  it('replaces a key without counting its old bytes twice', () => {
    const cache = createAnswerCache<Buffer>({ now: () => 0, maxBytes: 10, sizeOf: (value) => value.length })
    cache.set('a', Buffer.alloc(6), 1000)
    cache.set('a', Buffer.alloc(6), 1000)
    cache.set('b', Buffer.alloc(4), 1000)
    expect(cache.get('a')).toBeDefined()
    expect(cache.get('b')).toBeDefined()
  })
})

describe('createEmbeddedPictureCache', () => {
  it('keeps the shared limits of 200 entries and 32 MB', () => {
    expect(EMBEDDED_PICTURE_CACHE_MAX_ENTRIES).toBe(200)
    expect(EMBEDDED_PICTURE_CACHE_MAX_BYTES).toBe(32 * 1024 * 1024)
    const cache = createEmbeddedPictureCache(() => 0)
    const picture = (size: number) => ({ kind: 'image' as const, mediaType: 'image/png', bytes: Buffer.alloc(size) })
    cache.set('chain-1:first', picture(20 * 1024 * 1024), 1000)
    cache.set('chain-137:second', picture(20 * 1024 * 1024), 1000)
    expect(cache.get('chain-1:first')).toBeUndefined()
    expect(cache.get('chain-137:second')).toBeDefined()
  })
})
