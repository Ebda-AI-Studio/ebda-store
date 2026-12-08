import { defineConfig, devices } from '@playwright/test';

/**
 * The first-shop journey: a new person signs up, opens a shop, sells and handles the orders, in a real browser against the four real
 * Workers in local workerd (tests/first-shop-e2e/stack.mjs). No stand-in API, no seeded store, made-up data only.
 *
 *   bash tests/first-shop-e2e/build.sh && npx playwright test -c playwright.first-shop.config.ts
 *
 * Every host name resolves to the local front, so the production names in the bundles can never reach production.
 */
const PORT = Number(process.env.FIRST_SHOP_PORT || 4943);
const CONTROL = Number(process.env.FIRST_SHOP_CONTROL_PORT || 4944);

export default defineConfig({
  testDir: './tests/first-shop-e2e',
  // `.e2e.ts`, not `.spec.ts`: vitest's root include collects every *.spec.ts.
  testMatch: /.*\.e2e\.ts$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  outputDir: 'test-results/first-shop',
  use: {
    ...devices['Desktop Chrome'],
    ignoreHTTPSErrors: true,
    locale: 'ar-EG',
    timezoneId: 'Africa/Cairo',
    actionTimeout: 15_000,
    // local only: CI uploads nothing (public repo)
    trace: process.env.CI ? 'off' : 'retain-on-failure',
    screenshot: process.env.CI ? 'off' : 'only-on-failure',
    launchOptions: {
      args: [
        `--host-resolver-rules=MAP * 127.0.0.1:${PORT}`,
        '--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests',
      ],
    },
  },
  webServer: {
    command: 'node tests/first-shop-e2e/stack.mjs',
    url: `http://127.0.0.1:${CONTROL}/build`,
    timeout: 180_000,
    // never an older stack: it would hold another build and another run's shops
    reuseExistingServer: false,
    stdout: 'pipe',
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
  },
});
