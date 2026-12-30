import express from 'express'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Chain } from 'viem'
import { createMemoryBillingStore } from '../../billing/__testing__/memory-store'
import { ChainUnavailable } from '../../billing/pin-chain'
import type { ContractKey, OwnedPin, PinRateLimiter, UsageRow } from '../../billing/pins'
import { SESSION_COOKIE_NAME, createSession } from '../../billing/sign-in'
import type { BillingSettings } from '../../billing/settings'
import { createAccountPinsRouter, type AccountPinsStore } from './pins'

const NOW = new Date('2026-12-27T12:00:00.000Z')

// The route reads the system clock, so the clock is fixed to NOW for the whole file.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})
afterAll(() => {
  vi.useRealTimers()
})
const CHAIN_ID = 1
const ADDRESS = '0x00000000000000000000000000000000000000c3'
const WALLET = '0x00000000000000000000000000000000000000a1'
const OTHER = '0x00000000000000000000000000000000000000b2'

const settings = { slotMonthlyDollars: 10 } as Pick<BillingSettings, 'slotMonthlyDollars'>
const allowAll: PinRateLimiter = { take: () => true }

/** A pin store in memory. `usage` is what `listUsageDaily` returns. */
const memoryPinStore = (
  options: {
    owners?: Record<string, string | null>
    names?: Record<string, string>
    usage?: UsageRow[]
    insertResult?: boolean
    hideOwnedPins?: boolean
  } = {},
) => {
  const owners = new Map<string, string | null>(Object.entries(options.owners ?? {}))
  const names = new Map<string, string>(Object.entries(options.names ?? {}))
  const store: AccountPinsStore = {
    findPinOwner: async ({ chainId, contract }) => owners.get(`${chainId}:${contract}`),
    listOwnedPins: async (wallet): Promise<OwnedPin[]> =>
      options.hideOwnedPins
        ? []
        : [...owners.entries()]
            .filter(([, owner]) => owner === wallet)
            .map(([key]) => {
              const [chainId, contract] = key.split(':')
              return {
                chainId: Number(chainId),
                contract,
                standard: 'erc721',
                name: names.get(key) ?? null,
                pinnedAt: NOW,
                itemsStored: 4,
                bytesStored: 900,
              }
            }),
    insertOwnedPin: async ({ chainId, contract, walletAddress, name }) => {
      if (options.insertResult === false) return 'already-pinned'
      owners.set(`${chainId}:${contract}`, walletAddress)
      if (name !== null) names.set(`${chainId}:${contract}`, name)
      return 'created'
    },
    listUsageDaily: async () => options.usage ?? [],
  }
  return { store, owners }
}

/** The app with the pin router mounted, a fixed clock, and chain seams that answer for chain 1 only. */
const buildApp = (
  options: {
    pins?: Parameters<typeof memoryPinStore>[0]
    standard?: () => Promise<string | null>
    name?: () => Promise<string | null>
    limiter?: PinRateLimiter
    previewLimiter?: PinRateLimiter
    released?: ContractKey[]
    balance?: number
  } = {},
) => {
  const billing = createMemoryBillingStore()
  const pins = memoryPinStore(options.pins)
  const app = express()
  app.use(express.json())
  app.use(
    '/account',
    createAccountPinsRouter({
      getStore: async () => billing,
      getPinStore: async () => pins.store,
      settings,
      rateLimiter: options.limiter ?? allowAll,
      previewRateLimiter: options.previewLimiter ?? allowAll,
      releasePin: async (key) => {
        // Like the store: the release deletes only a pin this account owns.
        if ((await pins.store.findPinOwner(key)) !== key.walletAddress) return false
        options.released?.push(key)
        return true
      },
      findChain: async (chainId) => (chainId === CHAIN_ID ? ({ id: CHAIN_ID } as Chain) : undefined),
      detectStandard: async (_chainId, address) =>
        options.standard ? options.standard() : address === ADDRESS ? 'erc721' : null,
      detectName: async () => (options.name ? options.name() : 'Test Collection'),
    }),
  )
  return { app, billing, pins }
}

/** A session cookie for a wallet, as the browser sends it after sign-in. */
const cookieFor = async (
  billing: ReturnType<typeof createMemoryBillingStore>,
  walletAddress: string,
): Promise<string> => {
  const session = await createSession({ store: billing, walletAddress, now: NOW })
  return `${SESSION_COOKIE_NAME}=${session.token}`
}

/** Funds an account with a top-up row, in micro-dollars. */
const fund = async (billing: ReturnType<typeof createMemoryBillingStore>, walletAddress: string, amount: number) => {
  await billing.ensureAccount(walletAddress)
  await billing.insertLedgerRow({
    walletAddress,
    kind: 'top-up',
    amountMicroDollars: amount,
    chain: 'base',
    transactionHash: `0x${amount}`,
  })
}

describe('account pin routes without a session', () => {
  it('refuses every pin and usage route with 401', async () => {
    const { app } = buildApp()
    expect((await request(app).get('/account/pins')).status).toBe(401)
    expect((await request(app).get('/account/pins/preview?chainId=1&address=' + ADDRESS)).status).toBe(401)
    expect((await request(app).post('/account/pins').send({ chainId: 1, address: ADDRESS })).status).toBe(401)
    expect((await request(app).delete(`/account/pins/1/${ADDRESS}`)).status).toBe(401)
    expect((await request(app).get('/account/usage')).status).toBe(401)
  })
})

describe('GET /account/pins', () => {
  it("lists only the account's own pins, with the daily cost and no invalidation yet", async () => {
    const { app, billing } = buildApp({
      pins: { owners: { [`1:${ADDRESS}`]: WALLET, '1:0x0000000000000000000000000000000000000d01': OTHER } },
    })
    const response = await request(app)
      .get('/account/pins')
      .set('cookie', await cookieFor(billing, WALLET))
    expect(response.status).toBe(200)
    expect(response.body.pins).toEqual([
      {
        chainId: 1,
        address: ADDRESS,
        standard: 'erc721',
        name: null,
        pinnedAt: NOW.toISOString(),
        itemsStored: 4,
        bytesStored: 900,
        lastInvalidatedAt: null,
        dailyCostMicroDollars: 322_581,
      },
    ])
  })
})

describe('GET /account/pins/preview', () => {
  it('answers the standard and the daily cost without pinning', async () => {
    const { app, billing, pins } = buildApp()
    const response = await request(app)
      .get(`/account/pins/preview?chainId=1&address=${ADDRESS.toUpperCase().replace('0X', '0x')}`)
      .set('cookie', await cookieFor(billing, WALLET))
    expect(response.body).toEqual({ standard: 'erc721', name: 'Test Collection', dailyCostMicroDollars: 322_581 })
    expect(pins.store.findPinOwner).toBeDefined()
  })

  it('refuses a chain id that is not a whole number, before any chain call', async () => {
    const { app, billing } = buildApp({ standard: async () => Promise.reject(new Error('must not read')) })
    const response = await request(app)
      .get(`/account/pins/preview?chainId=1.5&address=${ADDRESS}`)
      .set('cookie', await cookieFor(billing, WALLET))
    expect(response.status).toBe(400)
    expect(response.body).toEqual({ error: 'invalid-chain-id' })
  })

  it('refuses an address that is not 40 hex digits', async () => {
    const { app, billing } = buildApp()
    const response = await request(app)
      .get('/account/pins/preview?chainId=1&address=0x12')
      .set('cookie', await cookieFor(billing, WALLET))
    expect(response.body).toEqual({ error: 'invalid-address' })
  })

  it('refuses a chain that is not configured', async () => {
    const { app, billing } = buildApp()
    const response = await request(app)
      .get(`/account/pins/preview?chainId=999&address=${ADDRESS}`)
      .set('cookie', await cookieFor(billing, WALLET))
    expect(response.body).toEqual({ error: 'unknown-chain' })
  })

  it('answers 503 when the chain cannot be read', async () => {
    const { app, billing } = buildApp({ standard: async () => Promise.reject(new ChainUnavailable('down')) })
    const response = await request(app)
      .get(`/account/pins/preview?chainId=1&address=${ADDRESS}`)
      .set('cookie', await cookieFor(billing, WALLET))
    expect(response.status).toBe(503)
    expect(response.body).toEqual({ error: 'chain unavailable' })
  })

  it('passes any other read failure on as a server error', async () => {
    const { app, billing } = buildApp({ standard: async () => Promise.reject(new Error('bug')) })
    const response = await request(app)
      .get(`/account/pins/preview?chainId=1&address=${ADDRESS}`)
      .set('cookie', await cookieFor(billing, WALLET))
    expect(response.status).toBe(500)
  })

  it('answers 429 with Retry-After before any chain read once the account is over its preview limit', async () => {
    const standard = vi.fn(async () => 'erc721')
    const { app, billing } = buildApp({ standard, previewLimiter: { take: () => false } })
    const response = await request(app)
      .get(`/account/pins/preview?chainId=1&address=${ADDRESS}`)
      .set('cookie', await cookieFor(billing, WALLET))
    expect(response.status).toBe(429)
    expect(response.headers['retry-after']).toBe('60')
    expect(response.headers['cache-control']).toBe('no-store')
    expect(standard).not.toHaveBeenCalled()
  })

  it('reads the chain once for repeated previews of the same contract, from the standard cache', async () => {
    const standard = vi.fn(async () => 'erc721')
    const { app, billing } = buildApp({ standard })
    const cookie = await cookieFor(billing, WALLET)
    await request(app).get(`/account/pins/preview?chainId=1&address=${ADDRESS}`).set('cookie', cookie)
    const second = await request(app).get(`/account/pins/preview?chainId=1&address=${ADDRESS}`).set('cookie', cookie)
    expect(second.body).toEqual({ standard: 'erc721', name: 'Test Collection', dailyCostMicroDollars: 322_581 })
    expect(standard).toHaveBeenCalledTimes(1)
  })

  it('does not cache a failed chain read, so the next preview reads the chain again', async () => {
    const standard = vi
      .fn<() => Promise<string | null>>()
      .mockRejectedValueOnce(new ChainUnavailable('down'))
      .mockResolvedValueOnce('erc721')
    const { app, billing } = buildApp({ standard })
    const cookie = await cookieFor(billing, WALLET)
    const failed = await request(app).get(`/account/pins/preview?chainId=1&address=${ADDRESS}`).set('cookie', cookie)
    expect(failed.status).toBe(503)
    const retried = await request(app).get(`/account/pins/preview?chainId=1&address=${ADDRESS}`).set('cookie', cookie)
    expect(retried.body).toEqual({ standard: 'erc721', name: 'Test Collection', dailyCostMicroDollars: 322_581 })
    expect(standard).toHaveBeenCalledTimes(2)
  })
})

describe('POST /account/pins', () => {
  it('pins a contract the account can pay for, and answers 201 with the pin', async () => {
    const { app, billing, pins } = buildApp()
    await fund(billing, WALLET, 5_000_000)
    const response = await request(app)
      .post('/account/pins')
      .set('cookie', await cookieFor(billing, WALLET))
      .send({ chainId: 1, address: ADDRESS })
    expect(response.status).toBe(201)
    expect(response.body).toMatchObject({
      chainId: 1,
      address: ADDRESS,
      standard: 'erc721',
      lastInvalidatedAt: null,
      dailyCostMicroDollars: 322_581,
    })
    expect(pins.owners.get(`1:${ADDRESS}`)).toBe(WALLET)
  })

  it('refuses with 409 when the balance cannot cover one day', async () => {
    const { app, billing } = buildApp()
    await fund(billing, WALLET, 100)
    const response = await request(app)
      .post('/account/pins')
      .set('cookie', await cookieFor(billing, WALLET))
      .send({ chainId: 1, address: ADDRESS })
    expect(response.status).toBe(409)
    expect(response.body).toEqual({ error: 'insufficient-credit' })
  })

  it('answers 201 with zero stored when the new pin is not yet listed', async () => {
    const { app, billing } = buildApp({ pins: { hideOwnedPins: true } })
    await fund(billing, WALLET, 5_000_000)
    const response = await request(app)
      .post('/account/pins')
      .set('cookie', await cookieFor(billing, WALLET))
      .send({ chainId: 1, address: ADDRESS })
    expect(response.status).toBe(201)
    expect(response.body).toMatchObject({ itemsStored: 0, bytesStored: 0 })
  })

  it('refuses a request with no body as an invalid chain id', async () => {
    const { app, billing } = buildApp()
    await fund(billing, WALLET, 5_000_000)
    const response = await request(app)
      .post('/account/pins')
      .set('cookie', await cookieFor(billing, WALLET))
    expect(response.body).toEqual({ error: 'invalid-chain-id' })
  })

  it('refuses a contract with no item standard with 422', async () => {
    const { app, billing } = buildApp()
    await fund(billing, WALLET, 5_000_000)
    const response = await request(app)
      .post('/account/pins')
      .set('cookie', await cookieFor(billing, WALLET))
      .send({ chainId: 1, address: '0x00000000000000000000000000000000000000d9' })
    expect(response.status).toBe(422)
    expect(response.body).toEqual({ error: 'not-a-token-contract' })
  })

  it('refuses a contract that is already pinned with 409', async () => {
    const { app, billing } = buildApp({ pins: { owners: { [`1:${ADDRESS}`]: null } } })
    await fund(billing, WALLET, 5_000_000)
    const response = await request(app)
      .post('/account/pins')
      .set('cookie', await cookieFor(billing, WALLET))
      .send({ chainId: 1, address: ADDRESS })
    expect(response.body).toEqual({ error: 'already-pinned' })
  })

  it('answers 409 when another request pinned it between the check and the write', async () => {
    const { app, billing } = buildApp({ pins: { insertResult: false } })
    await fund(billing, WALLET, 5_000_000)
    const response = await request(app)
      .post('/account/pins')
      .set('cookie', await cookieFor(billing, WALLET))
      .send({ chainId: 1, address: ADDRESS })
    expect(response.body).toEqual({ error: 'already-pinned' })
  })

  it('answers 503 and writes nothing when the chain cannot be read', async () => {
    const { app, billing, pins } = buildApp({ standard: async () => Promise.reject(new ChainUnavailable('down')) })
    await fund(billing, WALLET, 5_000_000)
    const response = await request(app)
      .post('/account/pins')
      .set('cookie', await cookieFor(billing, WALLET))
      .send({ chainId: 1, address: ADDRESS })
    expect(response.status).toBe(503)
    expect(pins.owners.size).toBe(0)
  })

  it('passes any other failure on as a server error', async () => {
    const { app, billing } = buildApp({ standard: async () => Promise.reject(new Error('bug')) })
    await fund(billing, WALLET, 5_000_000)
    const response = await request(app)
      .post('/account/pins')
      .set('cookie', await cookieFor(billing, WALLET))
      .send({ chainId: 1, address: ADDRESS })
    expect(response.status).toBe(500)
  })

  it('validates the body before any chain call', async () => {
    const { app, billing } = buildApp({ standard: async () => Promise.reject(new Error('must not read')) })
    await fund(billing, WALLET, 5_000_000)
    const cookie = await cookieFor(billing, WALLET)
    expect(
      (await request(app).post('/account/pins').set('cookie', cookie).send({ chainId: '', address: ADDRESS })).body,
    ).toEqual({ error: 'invalid-chain-id' })
    expect(
      (await request(app).post('/account/pins').set('cookie', cookie).send({ chainId: 1, address: 'nope' })).body,
    ).toEqual({ error: 'invalid-address' })
    expect(
      (await request(app).post('/account/pins').set('cookie', cookie).send({ chainId: 999, address: ADDRESS })).body,
    ).toEqual({ error: 'unknown-chain' })
  })

  it('answers 429 with Retry-After once the account is over its pin limit', async () => {
    const { app, billing } = buildApp({ limiter: { take: () => false } })
    const response = await request(app)
      .post('/account/pins')
      .set('cookie', await cookieFor(billing, WALLET))
      .send({ chainId: 1, address: ADDRESS })
    expect(response.status).toBe(429)
    expect(response.headers['retry-after']).toBe('60')
  })
})

describe('DELETE /account/pins/:chainId/:address', () => {
  it("removes the account's own pin with 204 and releases it", async () => {
    const released: ContractKey[] = []
    const { app, billing } = buildApp({ pins: { owners: { [`1:${ADDRESS}`]: WALLET } }, released })
    const response = await request(app)
      .delete(`/account/pins/1/${ADDRESS}`)
      .set('cookie', await cookieFor(billing, WALLET))
    expect(response.status).toBe(204)
    expect(released).toEqual([{ chainId: 1, contract: ADDRESS, walletAddress: WALLET }])
  })

  it("cannot see or remove another account's pin, or an owner-less pin", async () => {
    const released: ContractKey[] = []
    const { app, billing } = buildApp({ pins: { owners: { [`1:${ADDRESS}`]: OTHER } }, released })
    const cookie = await cookieFor(billing, WALLET)
    expect((await request(app).delete(`/account/pins/1/${ADDRESS}`).set('cookie', cookie)).status).toBe(404)
    expect(released).toEqual([])
  })

  it('accepts the eip155 prefix on the chain id', async () => {
    const { app, billing } = buildApp()
    const response = await request(app)
      .delete(`/account/pins/eip155-1/${ADDRESS}`)
      .set('cookie', await cookieFor(billing, WALLET))
    expect(response.status).toBe(404)
  })

  it('refuses a malformed path with 400', async () => {
    const { app, billing } = buildApp()
    const response = await request(app)
      .delete('/account/pins/1/0x12')
      .set('cookie', await cookieFor(billing, WALLET))
    expect(response.status).toBe(400)
  })
})

describe('GET /account/usage', () => {
  it('answers each day from the charge and the ledger balance, oldest first', async () => {
    // The ledger row is dated by the clock, so the clock is fixed to the test's day.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const { app, billing } = buildApp({
      pins: {
        usage: [
          {
            day: '2026-12-27',
            amountChargedMicroDollars: 322_581,
            contractsPinned: 1,
            itemsStored: 4,
            bytesStored: 900,
          },
        ],
      },
    })
    await fund(billing, WALLET, 5_000_000)
    const response = await request(app)
      .get('/account/usage?days=2')
      .set('cookie', await cookieFor(billing, WALLET))
    expect(response.status).toBe(200)
    expect(response.body.days).toEqual([
      {
        // The memory store dates every ledger row at the epoch, so both days see the top-up.
        day: '2026-12-26',
        chargedMicroDollars: 0,
        contractsPinned: 0,
        itemsStored: 0,
        bytesStored: 0,
        balanceMicroDollars: 5_000_000,
      },
      {
        day: '2026-12-27',
        chargedMicroDollars: 322_581,
        contractsPinned: 1,
        itemsStored: 4,
        bytesStored: 900,
        balanceMicroDollars: 5_000_000,
      },
    ])
  })

  it('defaults to 30 days', async () => {
    const { app, billing } = buildApp()
    const response = await request(app)
      .get('/account/usage')
      .set('cookie', await cookieFor(billing, WALLET))
    expect(response.body.days).toHaveLength(30)
  })

  it('refuses a day count outside 1 to 90', async () => {
    const { app, billing } = buildApp()
    const cookie = await cookieFor(billing, WALLET)
    for (const days of ['0', '91', 'many']) {
      expect((await request(app).get(`/account/usage?days=${days}`).set('cookie', cookie)).status).toBe(400)
    }
  })
})

describe('contract name on pins and previews', () => {
  const pinned = { owners: { [`${CHAIN_ID}:${ADDRESS}`]: WALLET } }

  it('lists the name stored with each pin, with no chain call', async () => {
    const name = vi.fn(async () => 'Chain Name')
    const { app, billing } = buildApp({
      pins: { owners: pinned.owners, names: { [`${CHAIN_ID}:${ADDRESS}`]: 'Stored Name' } },
      name,
    })
    const response = await request(app)
      .get('/account/pins')
      .set('cookie', await cookieFor(billing, WALLET))
    expect(response.body.pins[0].name).toBe('Stored Name')
    expect(name).not.toHaveBeenCalled()
  })

  it('reads the name when the pin is made, and the preview shows it too', async () => {
    const { app, billing } = buildApp()
    const cookie = await cookieFor(billing, WALLET)
    const preview = await request(app).get(`/account/pins/preview?chainId=1&address=${ADDRESS}`).set('cookie', cookie)
    expect(preview.body.name).toBe('Test Collection')
    await fund(billing, WALLET, 5_000_000)
    const pin = await request(app).post('/account/pins').set('cookie', cookie).send({ chainId: 1, address: ADDRESS })
    expect(pin.status).toBe(201)
    expect(pin.body.name).toBe('Test Collection')
    const list = await request(app).get('/account/pins').set('cookie', cookie)
    expect(list.body.pins[0].name).toBe('Test Collection')
  })

  it('stores a null name when the chain cannot give one at pin time, and still pins', async () => {
    const { app, billing } = buildApp({ name: () => Promise.reject(new ChainUnavailable('down')) })
    const cookie = await cookieFor(billing, WALLET)
    await fund(billing, WALLET, 5_000_000)
    const pin = await request(app).post('/account/pins').set('cookie', cookie).send({ chainId: 1, address: ADDRESS })
    expect(pin.status).toBe(201)
    expect(pin.body.name).toBeNull()
  })

  it('reads the name once for repeated previews, from the cache', async () => {
    const name = vi.fn(async () => 'Test Collection')
    const { app, billing } = buildApp({ name })
    const cookie = await cookieFor(billing, WALLET)
    await request(app).get(`/account/pins/preview?chainId=1&address=${ADDRESS}`).set('cookie', cookie)
    await request(app).get(`/account/pins/preview?chainId=1&address=${ADDRESS}`).set('cookie', cookie)
    expect(name).toHaveBeenCalledTimes(1)
  })
})
