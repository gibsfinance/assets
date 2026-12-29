/**
 * What a visitor comes to do, driven end to end against a real API: find a token, copy its code, browse a
 * list, and share a link. Unlike the screenshot suite these assert behaviour, so they survive a restyle.
 *
 * By default Playwright starts this interface against the staging API. Set BASE_URL to drive a deployed one.
 */
import { test, expect, type Page } from '@playwright/test'

const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
const STUDIO_WITH_USDC = `/#/studio?chain=eip155-1&token=${USDC}`

test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

const copiedText = (page: Page) => page.evaluate(() => navigator.clipboard.readText())

/** True once the browser has decoded the picture, which a broken address never reaches. */
const isDrawn = (image: HTMLImageElement | SVGElement) => image instanceof HTMLImageElement && image.naturalWidth > 0

const expectPreviewOfUsdc = async (page: Page) => {
  const preview = page.getByRole('img', { name: 'USD Coin' })
  await expect(preview).toBeVisible()
  await expect.poll(() => preview.evaluate(isDrawn)).toBe(true)
}

test('find a token by network and search', async ({ page }) => {
  await page.goto('/#/studio')
  await page.getByRole('button', { name: /^Ethereum [\d,]+ tokens$/ }).click()
  await page
    .getByPlaceholder(/^Search [\d,]+ tokens/)
    .filter({ visible: true })
    .fill(USDC)
  // The cross-chain search still rewrites the result rows while its spinner runs. Wait for it to finish, then take
  // the first row for this address: every row is the same token, listed by a different list.
  await expect(page.locator('svg.icon-spin').filter({ visible: true })).toHaveCount(0)
  await page.getByText('0xa0b8...eb48', { exact: true }).filter({ visible: true }).first().click()

  await expect(page).toHaveURL(new RegExp(`chain=eip155-1&token=${USDC}`, 'i'))
  await expectPreviewOfUsdc(page)
})

test('a shared link restores its token', async ({ page }) => {
  await page.goto(STUDIO_WITH_USDC)
  await expectPreviewOfUsdc(page)
})

test('copied code and address name the chosen token', async ({ page }) => {
  await page.goto(STUDIO_WITH_USDC)
  await expectPreviewOfUsdc(page)
  await page.getByRole('button', { name: 'Show code output' }).click()

  await page.getByRole('button', { name: '<img>' }).click()
  await page.getByRole('button', { name: 'Copy Code' }).click()
  await expect(page.getByRole('button', { name: 'Copied!' })).toBeVisible()
  const code = await copiedText(page)
  expect(code).toContain('<img')
  expect(code.toLowerCase()).toContain(`/image/eip155-1/${USDC}`)

  await page.getByRole('button', { name: 'Copy URL' }).click()
  await expect.poll(() => copiedText(page)).toMatch(/^https?:\/\/\S+$/)
  const response = await page.request.get(await copiedText(page))
  expect(response.status()).toBe(200)
  expect(response.headers()['content-type']).toMatch(/^image\//)
})

test('import a published list into the editor', async ({ page }) => {
  const list = 'https://staging.gib.show/list/piteas/exchange'
  const { tokens } = await (await page.request.get(list)).json()

  await page.goto('/#/studio?editor=new')
  await page.getByPlaceholder('https://tokens.uniswap.org').filter({ visible: true }).fill(list)
  await page.getByRole('button', { name: 'Import', exact: true }).click()

  await expect(page.getByText(`${tokens.length} tokens`, { exact: true }).filter({ visible: true })).toBeVisible()
  await expect(page.getByText(tokens[0].name, { exact: true }).filter({ visible: true }).first()).toBeVisible()
})
