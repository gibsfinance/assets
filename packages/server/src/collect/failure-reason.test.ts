import { describe, expect, it } from 'vitest'
import { HttpRequestError } from 'viem'
import { failureReasonOf } from './failure-reason'

const withCode = (code: string, message = 'boom') => Object.assign(new Error(message), { code })

describe('failureReasonOf', () => {
  it.each([
    // The exact message of the pancake failure of 2026-12-15.
    [
      'http 404',
      new Error('https://raw.example/x.json answered 404 (content-type: text/plain; charset=utf-8): 404: Not Found'),
    ],
    ['http 429', new Error('HTTP 429')],
    ['http 503', new Error('RouteScan API returned HTTP 503: Service Unavailable')],
    ['http 500', new Error('Failed to fetch chain list: 500 Internal Server Error')],
    ['timeout', new DOMException('The operation was aborted due to timeout', 'TimeoutError')],
    ['timeout', new TypeError('fetch failed', { cause: withCode('UND_ERR_CONNECT_TIMEOUT') })],
    ['timeout', withCode('ETIMEDOUT')],
    ['network', new TypeError('fetch failed', { cause: withCode('ENOTFOUND') })],
    ['network', withCode('EPIPE')],
    ['invalid response', new Error('answer is not JSON', { cause: new SyntaxError('Unexpected token <') })],
    ['invalid response', new Error('Invalid response format from RouteScan API')],
    ['other', new Error('something else')],
    ['other', 'plain text'],
    ['other', undefined],
  ])('names %s', (reason, error) => {
    expect(failureReasonOf(error)).toBe(reason)
  })

  it('calls a failed chain read rpc, even under another error', () => {
    const cause = new HttpRequestError({ url: 'https://rpc.example/key-abc123', status: 502 })
    expect(failureReasonOf(new Error('scan failed', { cause }))).toBe('rpc')
  })

  it('calls a failed query database, even when its text quotes an HTTP status', () => {
    expect(failureReasonOf(new Error('Failed query: HTTP 404', { cause: withCode('42P01') }))).toBe('database')
  })

  it('never repeats the message, which can carry a key', () => {
    expect(failureReasonOf(new Error('connect https://rpc.example/key-abc123 failed'))).toBe('other')
  })

  it('stops on an error that is its own cause', () => {
    const error = new Error('loop')
    error.cause = error
    expect(failureReasonOf(error)).toBe('other')
  })
})
