import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { installTestWallet } from './test-wallet'

/** The served server on this machine, started by run-billing-journey.mjs. */
const API = `http://localhost:${process.env.BILLING_SERVER_PORT || 3456}`
/** A contract the chain stub answers as an ERC-721 named "Test Collection". */
const CONTRACT = '0x2222222222222222222222222222222222222222'
const TOP_UP_DOLLARS = 10
const MICRO_DOLLARS_PER_DOLLAR = 1_000_000
const here = path.dirname(fileURLToPath(import.meta.url))
/** Where the screenshots of each step go. Git-ignored; CI uploads them when the journey fails. */
const SHOTS = process.env.BILLING_SHOTS_DIR ?? path.join(here, 'test-results', 'screenshots')
const serverRoot = path.resolve(here, '../../../server')
const serverHooks = path.join(serverRoot, 'src/bin/register-hooks.ts')
const dailyChargeHelper = path.join(here, 'run-daily-charge.ts')

type LedgerRow = { kind: string; amountMicroDollars: number; chain: string; createdAt: string }
type Ledger = { balanceMicroDollars: number; rows: LedgerRow[] }
type Pin = {
  chainId: number
  address: string
  name: string | null
  standard: string | null
  dailyCostMicroDollars: number
}

/** Formats micro-dollars the way the page does: en-US, USD. */
const dollarText = (microDollars: number): string =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(microDollars / MICRO_DOLLARS_PER_DOLLAR)

/** Reads the signed-in account's ledger through the page's own cookies. */
const readLedger = async (page: Page): Promise<Ledger> => (await page.request.get(`${API}/account/ledger`)).json()

/** Reads the signed-in account's pinned contracts through the page's own cookies. */
const readPins = async (page: Page): Promise<Pin[]> => {
  const body = (await (await page.request.get(`${API}/account/pins`)).json()) as { pins: Pin[] }
  return body.pins
}

/**
 * Saves a full-page screenshot of one step. The sticky header is set to static first, in this test only, so it does not
 * float mid-page in the picture; the page is scrolled to the top first.
 */
const shot = async (page: Page, name: string) => {
  await page.evaluate(() => {
    window.scrollTo(0, 0)
    for (const element of document.querySelectorAll<HTMLElement>('*')) {
      const position = getComputedStyle(element).position
      if (position === 'fixed' || position === 'sticky') element.style.position = 'static'
    }
  })
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true })
}

test.beforeAll(() => mkdirSync(SHOTS, { recursive: true }))

test('signs in, tops up, pins a contract, and charges each day once', async ({ page }) => {
  test.setTimeout(240_000)
  const account = privateKeyToAccount(generatePrivateKey())
  await installTestWallet(page, account)

  // 1. Signed out.
  await page.goto('/#/account')
  const connect = page.getByRole('button', { name: 'Connect wallet and sign in' })
  await expect(connect).toBeVisible()
  await shot(page, '01-signed-out')

  // 2. Connect and sign in with a real signature; the server verifies it.
  await connect.click()
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
  await expect(page.getByText(new RegExp(account.address.slice(0, 6), 'i')).first()).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText(dollarText(0), { exact: true }).first()).toBeVisible({ timeout: 15_000 })
  await shot(page, '02-signed-in')

  // 3. Top up $10 through x402. The fake facilitator settles the payment.
  await page
    .getByRole('group', { name: 'Preset amounts' })
    .getByRole('button', { name: `$${TOP_UP_DOLLARS}` })
    .click()
  await page.getByRole('button', { name: 'Top up' }).click()
  await expect(page.getByText('Credit added to your account.')).toBeVisible({ timeout: 120_000 })
  await expect(
    page.getByText(dollarText(TOP_UP_DOLLARS * MICRO_DOLLARS_PER_DOLLAR), { exact: true }).first(),
  ).toBeVisible({ timeout: 15_000 })
  const afterTopUp = await readLedger(page)
  expect(afterTopUp.balanceMicroDollars).toBe(TOP_UP_DOLLARS * MICRO_DOLLARS_PER_DOLLAR)
  const topUpRow = afterTopUp.rows.find((row) => row.kind === 'top-up')
  expect(topUpRow?.chain).toBe('eip155:84532')
  await expect(page.getByText(/^Top-up, /).first()).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText('Base Sepolia').first()).toBeVisible({ timeout: 15_000 })
  await shot(page, '03-top-up')

  // 4. Preview the contract on the chain stub.
  await page.getByRole('button', { name: 'Ethereum', exact: true }).click()
  await page.getByRole('menuitemradio', { name: 'Base Sepolia', exact: true }).click()
  await page.locator('#pin-address').fill(CONTRACT)
  await expect(page.getByText('ERC-721', { exact: true }).first()).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('button', { name: /^Pin for .+ a day$/ })).toBeEnabled()
  await shot(page, '04-preview')

  // 5. Pin it. The row shows the name and the standard; one first-day charge comes off the balance.
  await page.getByRole('button', { name: /^Pin for .+ a day$/ }).click()
  const row = page.getByRole('listitem').filter({ hasText: 'Test Collection' })
  await expect(row).toBeVisible()
  await expect(row.getByText('Base Sepolia · ERC-721', { exact: true })).toBeVisible()
  const [pin] = await readPins(page)
  expect(pin.name).toBe('Test Collection')
  const charge = (await readLedger(page)).rows.find((entry) => entry.kind === 'charge')
  expect(charge?.amountMicroDollars).toBe(-pin.dailyCostMicroDollars)
  const balanceAfterCharge = TOP_UP_DOLLARS * MICRO_DOLLARS_PER_DOLLAR - pin.dailyCostMicroDollars
  expect((await readLedger(page)).balanceMicroDollars).toBe(balanceAfterCharge)
  await expect(page.getByText(dollarText(balanceAfterCharge), { exact: true }).first()).toBeVisible({ timeout: 15_000 })
  await shot(page, '05-pinned')

  // 6. The daily charge job runs for the same UTC day. It charges nothing, and the ledger stays as it was.
  const ledgerBefore = await readLedger(page)
  const jobOutput = execFileSync(process.execPath, ['--import', serverHooks, dailyChargeHelper], {
    cwd: serverRoot,
    env: process.env,
    encoding: 'utf8',
  })
  expect(jobOutput).toContain('daily charge: 0 account(s) charged')
  await page.reload()
  await expect(page.getByText(dollarText(balanceAfterCharge), { exact: true }).first()).toBeVisible({ timeout: 15_000 })
  expect(await readLedger(page)).toEqual(ledgerBefore)
  await shot(page, '06-daily-charge-again')

  // 7. The final dashboard, wide and narrow.
  await shot(page, '07-dashboard')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await expect(page.getByText(dollarText(balanceAfterCharge), { exact: true }).first()).toBeVisible({ timeout: 15_000 })
  await shot(page, '08-dashboard-390')
})
