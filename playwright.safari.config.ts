import { defineConfig, devices } from '@playwright/test';

/**
 * The path of a shopper in WebKit, the engine of every iPhone browser: Arabic, phone size, in a shop that was opened a minute before through
 * the merchant's own forms. Same local stack as the first-shop journey (the four real Workers, tests/first-shop-e2e/stack.mjs).
 *   bash tests/first-shop-e2e/build.sh && bash scripts/ci/install-webkit.sh && npx playwright test -c playwright.safari.config.ts
 * WebKit on Linux is not Safari on an iPhone: the keyboard, the toolbar, Apple Pay and older iOS versions need a real phone.
 */
const PROXY = Number(process.env.SAFARI_PROXY_PORT || 4945);
const CONTROL = Number(process.env.FIRST_SHOP_CONTROL_PORT || 4944);
// one shop per run; the workers inherit the name
process.env.SAFARI_RUN ??= Date.now().toString(36);

const iphone = devices['iPhone 14'];
/** The stack gives the merchant and the shopper different networks by this word. */
const as = (who: 'merchant' | 'shopper') => ({
  userAgent: `${iphone.userAgent} first-shop-${who}`,
});

export default defineConfig({
  testDir: './tests/safari',
  // `.e2e.ts`, not `.spec.ts`: vitest's root include collects every *.spec.ts.
  testMatch: /.*\.e2e\.ts$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  outputDir: 'test-results/safari',
  use: {
    ...iphone,
    ignoreHTTPSErrors: true,
    locale: 'ar-EG',
    timezoneId: 'Africa/Cairo',
    actionTimeout: 15_000,
    proxy: { server: `http://127.0.0.1:${PROXY}` },
    // CI uploads nothing (public repo)
    screenshot: process.env.CI ? 'off' : 'only-on-failure',
    trace: process.env.CI ? 'off' : 'retain-on-failure',
  },
  projects: [
    { name: 'merchant', testMatch: /open-shop\.e2e\.ts$/, use: as('merchant') },
    {
      name: 'shopper',
      testMatch: /shop\.e2e\.ts$/,
      testIgnore: /open-shop/,
      use: as('shopper'),
      dependencies: ['merchant'],
    },
  ],
  webServer: [
    {
      command: 'node tests/first-shop-e2e/stack.mjs',
      url: `http://127.0.0.1:${CONTROL}/build`,
      timeout: 180_000,
      reuseExistingServer: false,
      stdout: 'pipe',
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    },
    { command: 'node tests/safari/proxy.mjs', port: PROXY, reuseExistingServer: false },
  ],
});
