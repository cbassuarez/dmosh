import { defineConfig } from '@playwright/test'

// End-to-end checks that drive the real app. `npm run test:e2e` starts the
// dev server; DMOSH_E2E_URL points at one that is already running instead.
// DMOSH_E2E_CHROME selects a local Chrome rather than Playwright's download.
const port = 4319
const url = process.env.DMOSH_E2E_URL ?? `http://localhost:${port}/`

export default defineConfig({
  testDir: 'e2e',
  timeout: 300_000,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: url,
    viewport: { width: 1400, height: 900 },
    launchOptions: {
      executablePath: process.env.DMOSH_E2E_CHROME || undefined,
      args: ['--autoplay-policy=no-user-gesture-required'],
    },
  },
  webServer: process.env.DMOSH_E2E_URL ? undefined : {
    command: `npm run dev -- --port ${port} --strictPort`,
    url,
    reuseExistingServer: true,
    timeout: 120_000,
  },
})
