import { defineConfig, devices } from '@playwright/test'

// The billing journey runs against a local stack that run-billing-journey.mjs starts (Postgres, the server, a fake
// facilitator and a chain stub). Playwright starts only the interface dev server, on its own port.
const E2E_PORT = Number(process.env.E2E_PORT) || 5299

export default defineConfig({
  testDir: './e2e/billing',
  outputDir: './e2e/billing/test-results',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  // CI keeps an HTML report for the artifact; locally the list is enough.
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never', outputFolder: './e2e/billing/playwright-report' }]]
    : 'list',
  // Reduced motion ends the balance count-up at once, so a screenshot never catches the number mid-animation.
  use: { baseURL: `http://localhost:${E2E_PORT}`, colorScheme: 'light', reducedMotion: 'reduce' },
  projects: [
    {
      name: 'chromium',
      // CI names the runner's own Chrome, because browser downloads stall there (see playwright.config.ts).
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        channel: process.env.PLAYWRIGHT_CHROME_CHANNEL,
      },
    },
  ],
  webServer: {
    command: `npx vite --port ${E2E_PORT} --strictPort`,
    port: E2E_PORT,
    reuseExistingServer: false,
  },
})
