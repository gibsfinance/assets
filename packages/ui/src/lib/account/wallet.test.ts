import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EIP1193Provider } from 'viem'
import { WalletMissingError } from './account-api'
import { createPaymentFetch, injectedWallet, signInWithWallet } from './wallet'

const { clientConfigs, registrations, signers, wrapped } = vi.hoisted(() => ({
  registrations: [] as { network: string }[],
  clientConfigs: [] as unknown[],
  signers: [] as { address: string; signTypedData: (typedData: unknown) => Promise<string> }[],
  wrapped: vi.fn(),
}))

vi.mock('@x402/fetch', () => ({
  x402Client: class {
    setSpendControls(controls: unknown) {
      clientConfigs.push(controls)
      return this
    }

    register(network: string) {
      registrations.push({ network })
      return this
    }
  },
  wrapFetchWithPayment: (...args: unknown[]) => {
    wrapped(...args)
    return 'PAYMENT_FETCH'
  },
}))

vi.mock('@x402/evm', () => ({
  ExactEvmScheme: class {
    constructor(signer: never) {
      signers.push(signer)
    }
  },
}))

const ACCOUNT = '0x1111111111111111111111111111111111111111'

/** One EIP-1193 request as the wallet receives it. */
type RpcCall = { method: string; params?: readonly unknown[] }

/** A wallet that answers the EIP-1193 calls the sign-in and payment paths make. */
const fakeWallet = (accounts: string[] = [ACCOUNT]) => {
  const request = vi.fn(async ({ method }: RpcCall) => {
    if (method === 'eth_requestAccounts') return accounts
    if (method === 'personal_sign') return '0xsig'
    if (method === 'eth_signTypedData_v4') return '0xtyped'
    throw new Error(`unexpected ${method}`)
  })
  return { provider: { request } as unknown as EIP1193Provider, request }
}

/** The requests a fake wallet received with the given method. */
const callsTo = (request: ReturnType<typeof fakeWallet>['request'], method: string): RpcCall[] =>
  request.mock.calls.map(([call]) => call).filter((call) => call.method === method)

/** A JSON answer with the given status. */
const respond = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  registrations.length = 0
  signers.length = 0
  wrapped.mockReset()
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  Reflect.deleteProperty(globalThis, 'ethereum')
})

describe('injectedWallet', () => {
  it('is undefined when the browser has no wallet', () => {
    expect(injectedWallet()).toBeUndefined()
  })

  it('returns the provider the browser injected', () => {
    const { provider } = fakeWallet()
    Object.assign(globalThis, { ethereum: provider })
    expect(injectedWallet()).toBe(provider)
  })
})

describe('signInWithWallet', () => {
  it('refuses to start without a wallet', async () => {
    await expect(signInWithWallet(undefined)).rejects.toBeInstanceOf(WalletMissingError)
  })

  it('signs the message the server nonce asks for and posts it', async () => {
    const { provider, request } = fakeWallet()
    fetchMock
      .mockResolvedValueOnce(
        respond(200, {
          nonce: 'abcdef1234',
          expiresAt: '2026-12-27T12:05:00.000Z',
          domain: 'gib.show',
          chainIds: [1, 8453],
        }),
      )
      .mockResolvedValueOnce(respond(200, { walletAddress: ACCOUNT }))

    expect(await signInWithWallet(provider)).toEqual({ walletAddress: ACCOUNT })

    const [signCall] = callsTo(request, 'personal_sign')
    const text = Buffer.from(String(signCall?.params?.[0]).slice(2), 'hex').toString('utf8')
    expect(text).toContain('gib.show')
    expect(text).toContain('Chain ID: 1')
    expect(text).toContain('Nonce: abcdef1234')
    const posted = JSON.parse(fetchMock.mock.calls[1]?.[1]?.body as string) as { signature: string }
    expect(posted.signature).toBe('0xsig')
  })

  it('refuses when the server offers no sign-in chain', async () => {
    const { provider } = fakeWallet()
    fetchMock.mockResolvedValueOnce(
      respond(200, { nonce: 'abcdef1234', expiresAt: '2026-12-27T12:05:00.000Z', domain: 'gib.show', chainIds: [] }),
    )
    await expect(signInWithWallet(provider)).rejects.toThrow('the server offered no sign-in chain')
  })

  it('refuses when the wallet returns no account', async () => {
    const { provider } = fakeWallet([])
    await expect(signInWithWallet(provider)).rejects.toThrow('the wallet returned no account')
  })
})

describe('createPaymentFetch', () => {
  it('registers the exact EVM scheme for any EVM chain and wraps the global fetch with it', async () => {
    const { provider } = fakeWallet()
    expect(await createPaymentFetch(provider, { maxDollars: 10 })).toBe('PAYMENT_FETCH')
    expect(registrations).toEqual([{ network: 'eip155:*' }])
    expect(wrapped).toHaveBeenCalledWith(fetchMock, expect.anything())
  })

  it('caps each payment at the amount typed, so a server asking for more is refused', async () => {
    const { provider } = fakeWallet()
    await createPaymentFetch(provider, { maxDollars: 10 })
    expect(clientConfigs.at(-1)).toEqual({ maxAmountPerPayment: '$10' })
  })

  it('signs typed data with the connected account', async () => {
    const { provider, request } = fakeWallet()
    await createPaymentFetch(provider, { maxDollars: 10 })
    const signer = signers[0]
    expect(signer?.address).toBe(ACCOUNT)
    expect(
      await signer?.signTypedData({
        domain: {},
        types: { EIP712Domain: [], Transfer: [{ name: 'value', type: 'uint256' }] },
        primaryType: 'Transfer',
        message: { value: 1 },
      }),
    ).toBe('0xtyped')
    const [typedCall] = callsTo(request, 'eth_signTypedData_v4')
    expect(typedCall?.params?.[0]).toBe(ACCOUNT)
  })
})
