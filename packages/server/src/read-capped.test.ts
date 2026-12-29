import { describe, expect, it } from 'vitest'
import { DOWNLOADED_IMAGE_MAX_BYTES, imageResponseToBuffer, readCapped } from './read-capped'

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

describe('imageResponseToBuffer', () => {
  it('returns the bytes of a successful download', async () => {
    expect((await imageResponseToBuffer(new Response('png bytes')))?.toString()).toBe('png bytes')
  })

  it('answers null for an answer that is not a success', async () => {
    expect(await imageResponseToBuffer(new Response('gone', { status: 404 }))).toBeNull()
  })

  it('refuses a download over the limit', async () => {
    const response = new Response('x', { headers: { 'content-length': String(DOWNLOADED_IMAGE_MAX_BYTES + 1) } })
    await expect(imageResponseToBuffer(response)).rejects.toThrow('over')
  })

  it('refuses a page that redirects in the browser', async () => {
    await expect(imageResponseToBuffer(new Response('<script>window.location = "/"</script>'))).rejects.toThrow(
      'redirected',
    )
  })
})
