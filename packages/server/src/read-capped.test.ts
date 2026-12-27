import { describe, expect, it } from 'vitest'
import { readCapped } from './read-capped'

describe('readCapped', () => {
  it('returns a body within the limit', async () => {
    expect((await readCapped(new Response('hello'), 5))?.toString()).toBe('hello')
  })

  it('refuses a body that declares a larger length, before reading it', async () => {
    const response = new Response('hello', { headers: { 'content-length': '999' } })
    expect(await readCapped(response, 5)).toBeNull()
  })

  it('refuses a body that grows past the limit while it streams', async () => {
    expect(await readCapped(new Response('hello!'), 5)).toBeNull()
  })

  it('answers null for a response with no body', async () => {
    expect(await readCapped(new Response(null), 5)).toBeNull()
  })
})
