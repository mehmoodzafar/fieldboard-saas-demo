import { defineConfig } from '@playwright/test'

/** Uses the Chrome already on this PC. In CI, Playwright's own Chromium. */
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 45_000,
  expect: { timeout: 8_000 },
  workers: 2,
  fullyParallel: false,
  reporter: [['list']],
  // api first: board.spec changes the plan that api.spec sends events about. demo has its own database.
  projects: [
    { name: 'api', testMatch: 'api.spec.ts' },
    { name: 'board', testMatch: 'board.spec.ts', dependencies: ['api'] },
    { name: 'demo', testMatch: 'demo.spec.ts' },
  ],
  use: { baseURL: 'http://127.0.0.1:4103', channel: process.env.CI ? undefined : 'chrome', viewport: { width: 1440, height: 900 } },
  webServer: {
    command: 'npm run start',
    url: 'http://127.0.0.1:4103/login',
    reuseExistingServer: false,
    env: { STRIPE_WEBHOOK_SECRET: 'whsec_e2e_only', DEMO_PASSWORD: 'e2e-only-password' },
  },
})
