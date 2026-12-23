import { defineConfig, devices } from '@playwright/test'
import fs from 'node:fs'

// The Playwright package's default Chromium revision is not always downloaded in
// this environment. If an explicit executable is not provided and the known
// cached Chromium build exists, use it so `npm run test:e2e` works out of the box.
const CACHED_CHROMIUM = '/home/rezaldyns/.cache/ms-playwright/chromium-1259/chrome-linux64/chrome'
const executablePath =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
  (fs.existsSync(CACHED_CHROMIUM) ? CACHED_CHROMIUM : undefined)

const PORT = 1420
const BASE_URL = `http://127.0.0.1:${PORT}`

export default defineConfig({
  testDir: './tests/e2e',
  outputDir: 'test-results',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : 4,
  timeout: 45_000,
  expect: {
    timeout: 8_000,
  },
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    headless: true,
    viewport: { width: 1400, height: 880 },
    actionTimeout: 10_000,
    navigationTimeout: 20_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    launchOptions: {
      ...(executablePath ? { executablePath } : {}),
      args: ['--no-sandbox'],
    },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 880 } },
    },
  ],
  webServer: {
    command: `npm run dev -- --host 127.0.0.1`,
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
})
