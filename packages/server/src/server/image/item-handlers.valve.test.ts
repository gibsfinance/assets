import type { NextFunction, Request, Response } from 'express'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { failures } from '@gibs/utils/log'
import { getItemImage } from './item-handlers'

const KEY = 'valve-test-key-91c2'

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  budgetAllowed: { value: true },
}))

vi.mock('../../../config', async (importOriginal) => {
  const actual = (await importOriginal<typeof import('../../../config')>()).default
  return { default: { ...actual, valveRpcKey: 'valve-test-key-91c2' } }
})
vi.mock('../../item-image/chain-reader', () => ({ createChainReader: () => mocks.read }))
vi.mock('../../item-image/item-store', () => ({
  itemStore: () => ({ serveStored: async () => null, offer: async () => undefined }),
}))
vi.mock('./rate-limit', () => ({
  createRateLimiter: () => ({
    check: () => mocks.budgetAllowed.value,
    canSpend: () => mocks.budgetAllowed.value,
    reset: () => undefined,
    trackedImages: () => 0,
    sweeps: () => 0,
  }),
}))

const ADDRESS = '0x0000000000000000000000000000000000000abc'

/** Runs the handler for one request from one caller and returns what it sent. */
const run = async (chainId: string, remoteAddress = '203.0.113.9') => {
  const body: { value: unknown; statusCode: number } = { value: undefined, statusCode: 200 }
  const res = {
    statusCode: 200,
    status(code: number) {
      res.statusCode = code
      return res
    },
    json(value: unknown) {
      body.value = value
      return res
    },
    send(value: unknown) {
      body.value = value
      return res
    },
    type: () => res,
    set: () => res,
    setHeader: () => res,
    getHeader: () => undefined,
  }
  const request = { params: { chainId, address: ADDRESS, tokenNumber: '1' }, headers: {}, ip: remoteAddress }
  await getItemImage(request as unknown as Request, res as unknown as Response, vi.fn() as unknown as NextFunction)
  return { statusCode: res.statusCode, body: body.value }
}

/** Every string the test process printed, plus the project fetch's failure log. */
const everythingLogged = (spies: ReturnType<typeof vi.spyOn>[]) =>
  JSON.stringify([...spies.flatMap((spy) => spy.mock.calls), failures])

let fetchStub: ReturnType<typeof vi.fn>
let spies: ReturnType<typeof vi.spyOn>[]

beforeEach(() => {
  mocks.budgetAllowed.value = true
  mocks.read.mockReset().mockResolvedValue({ ok: false, reason: 'reverted' })
  failures.length = 0
  spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => undefined),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('valve probe failures', () => {
  it('leaves no key in the project fetch failures, the logs, or the response when valve answers 404', async () => {
    fetchStub = vi.fn(async () => new Response('not found', { status: 404 }))
    vi.stubGlobal('fetch', fetchStub)
    const result = await run('10')
    const probed = fetchStub.mock.calls.map((call) => String(call[0]))
    expect(probed).toContain(`https://one.valve.city/rpc/${KEY}/evm/10`)
    expect(everythingLogged(spies)).not.toContain(KEY)
    expect(JSON.stringify(result.body)).not.toContain(KEY)
  })

  it('leaves no key in the logs or the response when the probe throws an error that names the address', async () => {
    fetchStub = vi.fn(async (url: string) => {
      throw new Error(`socket hang up at ${url}`)
    })
    vi.stubGlobal('fetch', fetchStub)
    const result = await run('100')
    expect(fetchStub).toHaveBeenCalled()
    expect(everythingLogged(spies)).not.toContain(KEY)
    expect(JSON.stringify(result.body)).not.toContain(KEY)
  })
})

describe('valve probe storms', () => {
  it('sends one probe for twenty concurrent requests for one unseen chain', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    fetchStub = vi.fn(async () => {
      await gate
      return new Response(JSON.stringify({ result: '0x2a' }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchStub)
    const requests = Array.from({ length: 20 }, (_, index) => run('42161', `203.0.113.${index + 10}`))
    await new Promise((resolve) => setImmediate(resolve))
    release()
    await Promise.all(requests)
    const probes = fetchStub.mock.calls.filter((call) => String(call[0]).includes(`/rpc/${KEY}/evm/42161`))
    expect(probes).toHaveLength(1)
  })

  it('sends no probe for a request the budget refuses', async () => {
    mocks.budgetAllowed.value = false
    fetchStub = vi.fn(async () => new Response(JSON.stringify({ result: '0x38' }), { status: 200 }))
    vi.stubGlobal('fetch', fetchStub)
    const result = await run('56')
    expect(result.statusCode).not.toBe(404)
    expect(fetchStub).not.toHaveBeenCalled()
  })
})

describe('unoffered chains', () => {
  it('answers 404 for a local chain with no address, without any probe', async () => {
    fetchStub = vi.fn(async () => new Response('never', { status: 500 }))
    vi.stubGlobal('fetch', fetchStub)
    const result = await run('31337')
    expect(result.statusCode).toBe(404)
    expect(result.body).toEqual({ error: 'unsupported-chain' })
    expect(fetchStub).not.toHaveBeenCalled()
  })
})
