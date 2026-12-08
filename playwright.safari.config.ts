import { defineConfig, devices } from '@playwright/test';

/**
 * The path of a shopper and the sign-up of a merchant in WebKit, the engine of every iPhone browser: Arabic, phone size.
 * LOCAL stack only (the suite refuses another address): the seeded showroom stores, the API on :4000, `next dev` of apps/web on :3400 and of
 * apps/admin on :3101, as the CI job starts them. It stops before "Place order".
 *   bash scripts/ci/install-webkit.sh && npx playwright test -c playwright.safari.config.ts
 * WebKit on Linux is not Safari on an iPhone: the keyboard, the toolbar and Apple Pay need a real phone.
 */
export default defineConfig({
  testDir: './tests/safari',
  // `.e2e.ts`, not `.spec.ts`: vitest's root include collects every *.spec.ts.
  testMatch: /.*\.e2e\.ts$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  use: {
    ...devices['iPhone 14'],
    locale: 'ar-EG',
    actionTimeout: 20_000,
    navigationTimeout: 120_000,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'iphone-ar' }],
});
