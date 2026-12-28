import { describe, expect, it } from 'vitest'
import { createRequestCounter } from './request-counter'

describe('createRequestCounter', () => {
  it('counts the requests for a key inside the window, including the current one', () => {
    let time = 0
    const counter = createRequestCounter({ now: () => time, windowMs: 100, keepPerItem: 5 })
    expect(counter.record('a')).toBe(1)
    time = 50
    expect(counter.record('a')).toBe(2)
    expect(counter.record('b')).toBe(1)
  })

  it('forgets a request once it is older than the window', () => {
    let time = 0
    const counter = createRequestCounter({ now: () => time, windowMs: 100, keepPerItem: 5 })
    counter.record('a')
    time = 99
    expect(counter.record('a')).toBe(2)
    time = 100
    expect(counter.record('a')).toBe(2)
    time = 200
    expect(counter.record('a')).toBe(1)
  })

  it('keeps only as many request times as it needs, so the count saturates above the threshold', () => {
    const counter = createRequestCounter({ now: () => 0, windowMs: 100, keepPerItem: 3 })
    counter.record('a')
    counter.record('a')
    expect(counter.record('a')).toBe(3)
    expect(counter.record('a')).toBe(3)
  })

  it('drops the least recently counted key once it holds too many', () => {
    const counter = createRequestCounter({ now: () => 0, windowMs: 100, keepPerItem: 5, maxItems: 2 })
    counter.record('a')
    counter.record('b')
    counter.record('a')
    counter.record('c')
    // "b" was the least recently counted, so it starts again at one.
    expect(counter.record('b')).toBe(1)
    expect(counter.record('a')).toBe(1)
  })
})
