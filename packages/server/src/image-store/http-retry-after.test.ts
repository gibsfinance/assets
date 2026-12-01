import { describe, expect, it, vi } from 'vitest'
import { sendWithRetry } from './http'

const answersInOrder = (...answers: Response[]) => {
  const queue = [...answers]
  return async () => queue.shift() as Response
}

describe('sendWithRetry and Retry-After', () => {
  it('waits at least as long as a 429 answer asks', async () => {
    const sleep = vi.fn(async (_milliseconds: number) => undefined)
    const send = answersInOrder(
      new Response(null, { status: 429, headers: { 'retry-after': '7' } }),
      new Response('ok', { status: 200 }),
    )
    const response = await sendWithRetry(send, { sleep, retries: 3 })
    expect(response.status).toBe(200)
    expect(sleep).toHaveBeenCalledWith(7000)
  })

  it('falls back to the backoff when Retry-After is missing', async () => {
    const sleep = vi.fn(async (_milliseconds: number) => undefined)
    const send = answersInOrder(new Response(null, { status: 429 }), new Response('ok', { status: 200 }))
    await sendWithRetry(send, { sleep, retries: 3 })
    expect(sleep).toHaveBeenCalledTimes(1)
    expect(sleep.mock.calls[0][0]).toBeGreaterThan(0)
  })

  it('falls back to the backoff when Retry-After is not a whole number of seconds', async () => {
    const sleep = vi.fn(async (_milliseconds: number) => undefined)
    const send = answersInOrder(
      new Response(null, { status: 429, headers: { 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' } }),
      new Response('ok', { status: 200 }),
    )
    await sendWithRetry(send, { sleep, retries: 3 })
    expect(sleep.mock.calls[0][0]).toBeLessThan(7000)
  })
})
