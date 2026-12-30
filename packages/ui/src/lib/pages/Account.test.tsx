import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Account from './Account'
import { createPaymentFetch, injectedWallet, signInWithWallet, switchWalletChain } from '../account/wallet'
import { WalletMissingError } from '../account/account-api'

vi.mock('../account/wallet', () => ({
  injectedWallet: vi.fn(),
  signInWithWallet: vi.fn(),
  createPaymentFetch: vi.fn(),
  switchWalletChain: vi.fn(),
}))

const ACCOUNT = '0x1111111111111111111111111111111111111111'
const CONTRACT = '0x7e6E0F1d8C54D2F9a6c8B0E5f2d1C3A4B5e6F708'

/** A JSON answer with the given status, as a route handler. */
const json =
  (status: number, body: unknown = {}) =>
  () =>
    Promise.resolve(
      new Response(status === 204 ? null : JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    )

/** A ledger with a $12.50 balance, a top-up, and one charge. */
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

/** One pinned contract that costs $0.50 a day, so the balance lasts 25 days. */
const pinBody = () => ({
  chainId: 8453,
  address: CONTRACT,
  name: null,
  standard: 'ERC-721',
  pinnedAt: new Date().toISOString(),
  itemsStored: 1234,
  bytesStored: 2_400_000,
  lastInvalidatedAt: null,
  dailyCostMicroDollars: 500_000,
})

const usageBody = () => ({
  days: [
    {
      day: '2026-12-26',
      chargedMicroDollars: 500_000,
      contractsPinned: 1,
      itemsStored: 1234,
      bytesStored: 2_400_000,
      balanceMicroDollars: 13_000_000,
    },
    {
      day: '2026-12-27',
      chargedMicroDollars: 500_000,
      contractsPinned: 1,
      itemsStored: 1234,
      bytesStored: 2_400_000,
      balanceMicroDollars: 12_500_000,
    },
  ],
})

/** Routes keyed by `METHOD /path`. Any other request answers 404. */
type Routes = Record<string, () => Promise<Response>>

/** The route a request matches: same method, and a path the request's path ends with. */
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

/** A signed-in account with a balance, one pinned contract, usage, and billing on. */
const signedInRoutes = (): Routes => ({
  'GET /account/session': json(200, { walletAddress: ACCOUNT }),
  'GET /account/ledger': json(200, ledgerBody()),
  'GET /account/pins': json(200, { pins: [pinBody()] }),
  'GET /account/usage': json(200, usageBody()),
  'GET /billing/status': json(200, {
    enabled: true,
    network: { chainId: 8453, name: 'Base' },
    dollarsPerCredit: 1,
    slotMonthlyDollars: 5,
    slotItemCap: 10000,
    slotByteCap: 1000000000,
  }),
  'GET /account/pins/preview': json(200, { name: null, standard: 'ERC-721', dailyCostMicroDollars: 300_000 }),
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

describe('Account page, signed out', () => {
  it('explains gib.show and offers the wallet, and does not read the account', async () => {
    const fetchMock = stubRoutes({ 'GET /account/session': json(401, { error: 'not signed in' }) })
    renderPage()
    expect(await screen.findByRole('button', { name: 'Connect wallet and sign in' })).toBeTruthy()
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/account/pins'))).toBe(false)
  })
  it('shows the session as being checked, then as failed', async () => {
    stubRoutes({ 'GET /account/session': () => new Promise<Response>(() => {}) })
    const { unmount } = renderPage()
    expect(await screen.findByText('Checking your session…')).toBeTruthy()
    unmount()
    stubRoutes({ 'GET /account/session': json(500) })
    renderPage()
    expect((await screen.findByRole('alert')).textContent).toMatch(/session could not be checked/)
  })
  it('signs in with the wallet and then shows the account', async () => {
    let signedIn = false
    stubRoutes({
      ...signedInRoutes(),
      'GET /account/session': () => json(signedIn ? 200 : 401, { walletAddress: ACCOUNT })(),
    })
    vi.mocked(signInWithWallet).mockImplementation(async () => {
      signedIn = true
      return { walletAddress: ACCOUNT }
    })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Connect wallet and sign in' }))
    expect(await screen.findByText('$12.50')).toBeTruthy()
    expect(signInWithWallet).toHaveBeenCalledWith(wallet)
  })
  it('explains a sign-in with no wallet installed', async () => {
    stubRoutes({ 'GET /account/session': json(401) })
    vi.mocked(injectedWallet).mockReturnValue(undefined)
    vi.mocked(signInWithWallet).mockRejectedValue(new WalletMissingError('no wallet'))
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Connect wallet and sign in' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/No wallet was found/)
  })
})

/** The top-up section sits behind its button until the person opens it. */
const openTopUp = async () => fireEvent.click(await screen.findByRole('button', { name: 'Top up' }))

/** The contract address field. The pin form sits behind its button once contracts are pinned. */
const pinAddressField = async () => {
  const opener = await screen.findByRole('button', { name: '+ Pin a contract' }).catch(() => null)
  if (opener) fireEvent.click(opener)
  return screen.findByLabelText('Contract address')
}

/** The remove control, opened from its contract's details first. */
const openRemove = async () => {
  fireEvent.click((await screen.findByText(/a day ›/)).closest('summary') as HTMLElement)
  return screen.findByRole('button', { name: 'Remove' })
}

describe('Account page, signed in', () => {
  it('shows the overview, the pinned contract, the ledger and the top-up', async () => {
    stubRoutes(signedInRoutes())
    renderPage()
    expect(await screen.findByText('0x11111111...111111')).toBeTruthy()
    expect(await screen.findByText('$12.50')).toBeTruthy()
    expect(screen.getByText(/lasts about 25 days/)).toBeTruthy()
    expect(screen.getAllByText(/Base/).length).toBeGreaterThan(0)
    expect(screen.getByText('0x7e6E0F1d...e6F708')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Top up' })).toBeTruthy()
    expect(screen.getAllByText(/Base/)[0]).toBeTruthy()
  })
  it('shows the loading states while the account reads', async () => {
    stubRoutes({
      ...signedInRoutes(),
      'GET /account/pins': () => new Promise<Response>(() => {}),
      'GET /account/ledger': () => new Promise<Response>(() => {}),
    })
    renderPage()
    expect(await screen.findByText('Loading your pinned collections…')).toBeTruthy()
    expect(screen.getByText('Loading your credit…')).toBeTruthy()
  })
  it('shows the overview, pins and ledger as failed when their reads fail', async () => {
    stubRoutes({
      ...signedInRoutes(),
      'GET /account/pins': json(500),
      'GET /account/usage': json(500),
      'GET /account/ledger': json(401),
    })
    renderPage()
    expect(
      await screen.findByText('Your pinned collections could not be loaded. Reload the page to try again.'),
    ).toBeTruthy()
    expect(screen.getByText('Your credit could not be loaded. Reload the page to try again.')).toBeTruthy()
    expect(screen.getByText('The ledger could not be loaded.')).toBeTruthy()
  })
  it('says billing is off, from the status, and shows no top-up form', async () => {
    stubRoutes({ ...signedInRoutes(), 'GET /billing/status': json(200, { ...(await billingOffBody()) }) })
    renderPage()
    await openTopUp()
    expect(await screen.findByText('Billing is not enabled on this server.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Top up' })).toBeNull()
  })
  it('reports a billing status that could not be read', async () => {
    stubRoutes({ ...signedInRoutes(), 'GET /billing/status': json(500) })
    renderPage()
    await openTopUp()
    expect(await screen.findByText('Billing status could not be checked.')).toBeTruthy()
  })
  it('adds a contract, showing its standard and cost before the pin, and refreshes the list', async () => {
    let pinned = false
    const fetchMock = stubRoutes({
      ...signedInRoutes(),
      'GET /account/pins': () => json(200, { pins: pinned ? [pinBody()] : [] })(),
      'POST /account/pins': () => {
        pinned = true
        return json(201, pinBody())()
      },
    })
    renderPage()
    fireEvent.change(await pinAddressField(), { target: { value: CONTRACT } })
    expect(await screen.findByText(/ERC-721/)).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'Pin for $0.30 a day' }))
    expect(await openRemove()).toBeTruthy()
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'POST')).toBe(true)
  })
  it('explains a refused add: a duplicate and a contract with no token standard', async () => {
    stubRoutes({ ...signedInRoutes(), 'POST /account/pins': json(409) })
    renderPage()
    fireEvent.change(await pinAddressField(), { target: { value: CONTRACT } })
    fireEvent.click(await screen.findByRole('button', { name: 'Pin for $0.30 a day' }))
    expect(await screen.findByText('This contract is already pinned on this account.')).toBeTruthy()
  })
  it('explains an add the server could not carry out', async () => {
    stubRoutes({ ...signedInRoutes(), 'POST /account/pins': json(422, { error: 'not-a-token-contract' }) })
    renderPage()
    fireEvent.change(await pinAddressField(), { target: { value: CONTRACT } })
    fireEvent.click(await screen.findByRole('button', { name: 'Pin for $0.30 a day' }))
    expect(await screen.findByText('No token standard was detected, so this address cannot be pinned.')).toBeTruthy()
  })
  it('explains a failed add with the status it failed with', async () => {
    stubRoutes({ ...signedInRoutes(), 'POST /account/pins': json(500) })
    renderPage()
    fireEvent.change(await pinAddressField(), { target: { value: CONTRACT } })
    fireEvent.click(await screen.findByRole('button', { name: 'Pin for $0.30 a day' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/Something went wrong/)
  })
  it('removes a contract after the second step, and refreshes the list', async () => {
    let removed = false
    stubRoutes({
      ...signedInRoutes(),
      'GET /account/pins': () => json(200, { pins: removed ? [] : [pinBody()] })(),
      [`DELETE /account/pins/8453/${CONTRACT}`]: () => {
        removed = true
        return json(204)()
      },
    })
    renderPage()
    fireEvent.click(await openRemove())
    fireEvent.click(await screen.findByRole('button', { name: 'Stop pinning' }))
    expect(await screen.findByText(/No collections pinned yet/)).toBeTruthy()
  })
  it('shows a refused removal', async () => {
    stubRoutes({ ...signedInRoutes(), [`DELETE /account/pins/8453/${CONTRACT}`]: json(404) })
    renderPage()
    fireEvent.click(await openRemove())
    fireEvent.click(await screen.findByRole('button', { name: 'Stop pinning' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/Something went wrong/)
  })
  it('says the contract could not be checked when the preview fails', async () => {
    stubRoutes({ ...signedInRoutes(), 'GET /account/pins/preview': json(500) })
    renderPage()
    fireEvent.change(await pinAddressField(), { target: { value: CONTRACT } })
    expect(await screen.findByText(/could not be checked/)).toBeTruthy()
  })
  it('shows the top-up as being checked while billing has not answered', async () => {
    stubRoutes({ ...signedInRoutes(), 'GET /billing/status': () => new Promise<Response>(() => {}) })
    renderPage()
    await openTopUp()
    expect(await screen.findByText('Checking billing…')).toBeTruthy()
  })
  it('shows a removal in progress on its own row', async () => {
    stubRoutes({
      ...signedInRoutes(),
      [`DELETE /account/pins/8453/${CONTRACT}`]: () => new Promise<Response>(() => {}),
    })
    renderPage()
    fireEvent.click(await openRemove())
    fireEvent.click(await screen.findByRole('button', { name: 'Stop pinning' }))
    expect(await screen.findByRole('button', { name: 'Stopping…' })).toBeTruthy()
  })
  it('shows the five most recent ledger rows, and every row on request', async () => {
    const rows = Array.from({ length: 7 }, (_, index) => ({
      kind: 'top-up',
      amountMicroDollars: 1_000_000,
      chain: 'base-sepolia',
      createdAt: `2026-12-${10 + index}T10:00:00Z`,
    }))
    stubRoutes({ ...signedInRoutes(), 'GET /account/ledger': json(200, { balanceMicroDollars: 12_500_000, rows }) })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Show all' }))
    expect(await screen.findByRole('heading', { name: 'All activity' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show recent only' }))
    expect(await screen.findByRole('heading', { name: 'Recent activity' })).toBeTruthy()
  })
  it('signs out', async () => {
    let signedIn = true
    stubRoutes({
      ...signedInRoutes(),
      'GET /account/session': () => json(signedIn ? 200 : 401, { walletAddress: ACCOUNT })(),
      'POST /account/sign-out': () => {
        signedIn = false
        return json(204)()
      },
    })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
    expect(await screen.findByRole('button', { name: 'Connect wallet and sign in' })).toBeTruthy()
  })
  it('pays a top-up and reports that it was credited, then reports one that was already credited', async () => {
    const paid = (credited: boolean) =>
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              credited,
              amountMicroDollars: 10_000_000,
              chain: 'eip155:8453',
              transactionHash: '0xabc',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        ),
      )
    stubRoutes(signedInRoutes())
    vi.mocked(createPaymentFetch).mockResolvedValueOnce(paid(true) as unknown as typeof fetch)
    renderPage()
    await openTopUp()
    fireEvent.click(await screen.findByRole('button', { name: 'Top up' }))
    expect(await screen.findByText('Credit added to your account.')).toBeTruthy()
    expect(switchWalletChain).toHaveBeenCalledWith(wallet, 8453)
    vi.mocked(createPaymentFetch).mockResolvedValueOnce(paid(false) as unknown as typeof fetch)
    fireEvent.click(screen.getByRole('button', { name: 'Top up' }))
    expect(await screen.findByText('This payment was already credited to your account.')).toBeTruthy()
  })
  it('says billing is off when a payment answers 503', async () => {
    stubRoutes(signedInRoutes())
    vi.mocked(createPaymentFetch).mockResolvedValueOnce(vi.fn(json(503)) as unknown as typeof fetch)
    renderPage()
    await openTopUp()
    fireEvent.click(await screen.findByRole('button', { name: 'Top up' }))
    expect(await screen.findByText('Billing is not enabled on this server.')).toBeTruthy()
  })
  it('explains a top-up with no wallet installed', async () => {
    stubRoutes(signedInRoutes())
    vi.mocked(injectedWallet).mockReturnValue(undefined)
    renderPage()
    await openTopUp()
    fireEvent.click(await screen.findByRole('button', { name: 'Top up' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/No wallet was found/)
  })
})

/** The billing status with billing switched off. */
const billingOffBody = async () => ({
  enabled: false,
  network: { chainId: 8453, name: 'Base' },
  dollarsPerCredit: 1,
  slotMonthlyDollars: 5,
  slotItemCap: 10000,
  slotByteCap: 1000000000,
})
