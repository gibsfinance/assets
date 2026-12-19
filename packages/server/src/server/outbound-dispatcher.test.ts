/**
 * The connection guard, against a real server on this machine, which stands in for anything private.
 *
 * Why these matter: an address is checked when a list is submitted, but the list can redirect, or its
 * name can resolve somewhere else, by the time the collector reads it.
 */
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

type Answer = { address: string; family: number }
const { resolve } = vi.hoisted(() => ({ resolve: vi.fn() }))
vi.mock('node:dns', async (original) => ({
  ...(await original<typeof import('node:dns')>()),
  lookup: (name: string, _options: unknown, callback: (error: Error | null, answers: Answer[]) => void) =>
    resolve(name, callback),
}))

import { createOutboundDispatcher, fetchPublic, publicLookup } from './url-guard'

let port: number
const reached = vi.fn()
const server = http.createServer((request, response) => {
  reached(request.url)
  if (request.url === '/redirect') {
    response.writeHead(302, { location: `http://127.0.0.1:${port}/inside` }).end()
    return
  }
  response.end('inside')
})

beforeAll(async () => {
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
  port = (server.address() as AddressInfo).port
})
afterAll(() => void server.close())
beforeEach(() => {
  reached.mockClear()
  resolve.mockReset()
})

const refused = { cause: { message: expect.stringContaining('refused a connection to a private address') } }

describe('fetchPublic', () => {
  it.each(['127.0.0.1', '[::ffff:127.0.0.1]', '[::1]', '2130706433'])(
    'refuses the literal address %s',
    async (host) => {
      await expect(fetchPublic(`http://${host}:${port}/`)).rejects.toMatchObject(refused)
      expect(reached).not.toHaveBeenCalled()
    },
  )

  it('refuses a name that resolves to a private address, even beside a public one', async () => {
    resolve.mockImplementation((_name, callback) =>
      callback(null, [
        { address: '1.1.1.1', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ]),
    )
    await expect(fetchPublic(`http://list.example:${port}/`)).rejects.toMatchObject(refused)
    expect(reached).not.toHaveBeenCalled()
  })
})

describe('createOutboundDispatcher', () => {
  it('refuses a redirect from an allowed host to a private address', async () => {
    const dispatcher = createOutboundDispatcher({ trustedOrigins: [`http://localhost:${port}`] })
    const request = (path: string) => fetch(`http://localhost:${port}${path}`, { dispatcher } as RequestInit)

    // The operator's own host is reachable, so what stops the redirect is its destination.
    await expect(request('/').then((response) => response.text())).resolves.toBe('inside')
    await expect(request('/redirect')).rejects.toMatchObject(refused)
    expect(reached.mock.calls.flat()).toEqual(['/', '/redirect'])
  })
})

describe('a trusted origin', () => {
  it('does not extend to another port on the same host', async () => {
    resolve.mockImplementation((_name, callback) => callback(null, [{ address: '127.0.0.1', family: 4 }]))
    const dispatcher = createOutboundDispatcher({ trustedOrigins: ['http://localhost:1'] })
    await expect(fetch(`http://localhost:${port}/`, { dispatcher } as RequestInit)).rejects.toMatchObject(refused)
    expect(reached).not.toHaveBeenCalled()
  })
})

describe('a trusted origin on a default port', () => {
  it.each(['http://127.0.0.1', 'https://127.0.0.1'])('reaches %s', async (origin) => {
    const dispatcher = createOutboundDispatcher({ trustedOrigins: [origin] })
    // Nothing listens there, so the connection is tried and fails for its own reason.
    const failure = await fetch(origin, { dispatcher } as RequestInit).catch((error: Error) => String(error.cause))
    expect(failure).not.toContain('refused a connection to a private address')
  })
})

describe('publicLookup', () => {
  const answers = [
    { address: '1.1.1.1', family: 4 },
    { address: '2606:4700::1111', family: 6 },
  ]

  it('hands on every public answer, or only the first, as the caller asked', () => {
    resolve.mockImplementation((_name, callback) => callback(null, answers))
    const callback = vi.fn()
    publicLookup('list.example', { all: true }, callback)
    expect(callback).toHaveBeenLastCalledWith(null, answers)
    publicLookup('list.example', {}, callback)
    expect(callback).toHaveBeenLastCalledWith(null, '1.1.1.1', 4)
  })

  it('hands on a failed resolution', () => {
    const failure = new Error('ENOTFOUND')
    resolve.mockImplementation((_name, callback) => callback(failure, []))
    const callback = vi.fn()
    publicLookup('list.example', {}, callback)
    expect(callback).toHaveBeenCalledWith(failure, [])
  })
})
