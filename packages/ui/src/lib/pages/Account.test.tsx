import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import Account from './Account'
import { RequestFailure, WalletMissingError } from '../account/account-api'
import { createPaymentFetch, injectedWallet, signInWithWallet } from '../account/wallet'

vi.mock('../account/wallet', () => ({
  injectedWallet: vi.fn(),
  signInWithWallet: vi.fn(),
  createPaymentFetch: vi.fn(),
}))

const ACCOUNT = '0x1111111111111111111111111111111111111111'

/** A JSON answer with the given status, as a route handler. */
const json =
  (status: number, body: unknown = {}) =>
  () =>
    Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }))

/** A ledger with a $12.50 balance and a $0.50 charge made just now, so 25 days remain. */
const ledgerBody = () => ({
  walletAddress: ACCOUNT,
  balanceMicroDollars: 12_500_000,
  rows: [
    {
      kind: 'top-up',
      amountMicroDollars: 13_000_000,
      chain: 'eip155:8453',
      transactionHash: '0xabc',
      createdAt: new Date().toISOString(),
    },
    {
      kind: 'charge',
      amountMicroDollars: -500_000,
      chain: null,
      transactionHash: null,
      createdAt: new Date().toISOString(),
    },
  ],
})

/** Routes keyed by `METHOD /path`. Any other request answers 404. */
type Routes = Record<string, () => Promise<Response>>

/**
 * The route a request matches: same method, and a path that the request's path ends with, so the API root
 * prefix does not matter.
 */
const routeFor = (routes: Routes, method: string, pathname: string) =>
  Object.keys(routes).find((candidate) => {
    const [routeMethod, routePath] = candidate.split(' ')
    return routeMethod === method && pathname.endsWith(routePath ?? '')
  })

/** Points the global fetch at the routes and returns the mock, so a test can read its calls. */
const stubRoutes = (routes: Routes) => {
  const fetchMock = vi.fn((input: string, init?: RequestInit) => {
    const key = routeFor(routes, init?.method ?? 'GET', new URL(input, 'http://localhost').pathname)
    return (key === undefined ? json(404) : routes[key])()
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** A signed-in account with a readable ledger and an enabled billing route. */
const signedInRoutes = (): Routes => ({
  'GET /account/session': json(200, { walletAddress: ACCOUNT }),
  'GET /account/ledger': json(200, ledgerBody()),
  'POST /billing/top-up': json(400, { error: 'amount must be whole cents from 1 to 1000' }),
})

const renderPage = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <Account />
    </QueryClientProvider>,
  )
}

const wallet = { request: vi.fn() } as never

beforeEach(() => {
  vi.mocked(injectedWallet).mockReturnValue(wallet)
  vi.mocked(signInWithWallet).mockReset()
  vi.mocked(createPaymentFetch).mockReset()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('Account page', () => {
  it('asks a signed-out visitor to sign in, and does not read the ledger', async () => {
    const fetchMock = stubRoutes({
      'GET /account/session': json(401, { error: 'not signed in' }),
      'POST /billing/top-up': json(400),
    })
    renderPage()
    expect(await screen.findByRole('button', { name: 'Sign in with wallet' })).toBeTruthy()
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/account/ledger'))).toBe(false)
  })

  it('says the top-up is being checked while billing has not answered', async () => {
    stubRoutes({ ...signedInRoutes(), 'POST /billing/top-up': () => new Promise<Response>(() => {}) })
    renderPage()
    expect(await screen.findByText('Checking billing…')).toBeTruthy()
  })

  it('shows the balance, the days left, the ledger, and the top-up form for a signed-in account', async () => {
    stubRoutes(signedInRoutes())
    renderPage()
    expect(await screen.findByText(`Signed in as ${ACCOUNT}`)).toBeTruthy()
    expect(await screen.findByText('$12.50')).toBeTruthy()
    expect(screen.getByText('25 days')).toBeTruthy()
    expect(screen.getByText('eip155:8453')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Top up' })).toBeTruthy()
  })

  it('says billing is not enabled when the server answers 503, and shows no top-up form', async () => {
    stubRoutes({ ...signedInRoutes(), 'POST /billing/top-up': json(503, { error: 'billing is off' }) })
    renderPage()
    expect(await screen.findByText('Billing is not enabled on this server.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Top up' })).toBeNull()
  })

  it('reports a billing check that failed for another reason', async () => {
    stubRoutes({ ...signedInRoutes(), 'POST /billing/top-up': json(500) })
    renderPage()
    expect(await screen.findByText('Billing status could not be checked.')).toBeTruthy()
  })

  it('reports a session that could not be checked', async () => {
    stubRoutes({ 'GET /account/session': json(500) })
    renderPage()
    expect((await screen.findByRole('alert')).textContent).toMatch(/session could not be checked/)
  })

  it('shows the balance and the ledger as failed when the ledger answers 401', async () => {
    stubRoutes({ ...signedInRoutes(), 'GET /account/ledger': json(401) })
    renderPage()
    expect(await screen.findByText('Your balance could not be loaded.')).toBeTruthy()
    expect(screen.getByText('The ledger could not be loaded.')).toBeTruthy()
  })

  it('shows the balance and the ledger as failed when the ledger answers with a server error', async () => {
    stubRoutes({ ...signedInRoutes(), 'GET /account/ledger': json(500) })
    renderPage()
    expect(await screen.findByText('Your balance could not be loaded.')).toBeTruthy()
  })

  it('shows the balance as loading while the ledger has not answered', async () => {
    stubRoutes({ ...signedInRoutes(), 'GET /account/ledger': () => new Promise<Response>(() => {}) })
    renderPage()
    expect(await screen.findByText('Loading your balance…')).toBeTruthy()
  })

  it('signs in with the wallet and then shows the account', async () => {
    let signedIn = false
    stubRoutes({
      'GET /account/session': () => json(signedIn ? 200 : 401, { walletAddress: ACCOUNT })(),
      'GET /account/ledger': json(200, ledgerBody()),
      'POST /billing/top-up': json(400),
    })
    vi.mocked(signInWithWallet).mockImplementation(async () => {
      signedIn = true
      return { walletAddress: ACCOUNT }
    })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with wallet' }))
    expect(await screen.findByText(`Signed in as ${ACCOUNT}`)).toBeTruthy()
    expect(signInWithWallet).toHaveBeenCalledWith(wallet)
  })

  it('explains a sign-in with no wallet installed', async () => {
    stubRoutes({ 'GET /account/session': json(401), 'POST /billing/top-up': json(400) })
    vi.mocked(signInWithWallet).mockRejectedValue(new WalletMissingError('no wallet is installed'))
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with wallet' }))
    expect(await screen.findByText(/No wallet was found in this browser/)).toBeTruthy()
  })

  it('explains a sign-in the server refused', async () => {
    stubRoutes({ 'GET /account/session': json(401), 'POST /billing/top-up': json(400) })
    vi.mocked(signInWithWallet).mockRejectedValue(new RequestFailure(401))
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with wallet' }))
    expect(await screen.findByText(/signature was refused/)).toBeTruthy()
  })

  it('signs out and returns to the sign-in panel', async () => {
    let signedIn = true
    stubRoutes({
      'GET /account/session': () => json(signedIn ? 200 : 401, { walletAddress: ACCOUNT })(),
      'GET /account/ledger': json(200, ledgerBody()),
      'POST /billing/top-up': json(400),
      'POST /account/sign-out': () => {
        signedIn = false
        return json(200, { signedOut: true })()
      },
    })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
    expect(await screen.findByRole('button', { name: 'Sign in with wallet' })).toBeTruthy()
  })

  it('reports a top-up that settled and credited the account', async () => {
    stubRoutes(signedInRoutes())
    const paymentFetch = vi.fn(
      json(200, { credited: true, amountMicroDollars: 10_000_000, chain: 'eip155:8453', transactionHash: '0xdef' }),
    )
    vi.mocked(createPaymentFetch).mockResolvedValue(paymentFetch as never)
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Top up' }))
    expect(await screen.findByText('Credit added to your account.')).toBeTruthy()
    expect(createPaymentFetch).toHaveBeenCalledWith(wallet)
  })

  it('reports a top-up whose payment was already credited', async () => {
    stubRoutes(signedInRoutes())
    vi.mocked(createPaymentFetch).mockResolvedValue(
      json(200, {
        credited: false,
        amountMicroDollars: 10_000_000,
        chain: 'eip155:8453',
        transactionHash: '0xdef',
      }) as never,
    )
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Top up' }))
    expect(await screen.findByText('This payment was already credited to your account.')).toBeTruthy()
  })

  it('replaces the form with the billing-off notice when the top-up answers 503', async () => {
    stubRoutes(signedInRoutes())
    vi.mocked(createPaymentFetch).mockResolvedValue(json(503, { error: 'billing is off' }) as never)
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Top up' }))
    expect(await screen.findByText('Billing is not enabled on this server.')).toBeTruthy()
  })

  it('explains a top-up with no wallet installed', async () => {
    stubRoutes(signedInRoutes())
    vi.mocked(injectedWallet).mockReturnValue(undefined)
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Top up' }))
    expect(await screen.findByText(/No wallet was found in this browser/)).toBeTruthy()
  })

  it('explains a payment that was not completed', async () => {
    stubRoutes(signedInRoutes())
    vi.mocked(createPaymentFetch).mockResolvedValue(json(402, { error: 'payment required' }) as never)
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Top up' }))
    expect(await screen.findByText('The payment was not completed. No credit was added.')).toBeTruthy()
  })
})
