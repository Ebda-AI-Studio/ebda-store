import { defineConfig, devices } from '@playwright/test';

/**
 * The emailed one-time links against Next's REAL app router (the version the lockfile pins), in a real browser. jsdom cannot
 * show how `history.replaceState`, Back and `router.refresh()` behave next to the router, so these tests start
 *   - the real admin app (`apps/admin`, `next dev`), for the language restore on its emailed pages, and
 *   - a small Next app (tests/router-proof/fixture) whose reset page runs the storefront's own `emailed-token.ts` exactly like
 *     the storefront page does (a mount effect), for Back and refresh.
 * Run: npx playwright test -c playwright.router-proof.config.ts
 */
const ADMIN = Number(process.env.ROUTER_PROOF_ADMIN_PORT || 3101);
const FIXTURE = Number(process.env.ROUTER_PROOF_FIXTURE_PORT || 3103);

export default defineConfig({
  testDir: './tests/router-proof',
  // `.e2e.ts`, not `.spec.ts`: vitest's root include collects every *.spec.ts.
  testMatch: /.*\.e2e\.ts$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  outputDir: 'test-results/router-proof',
  use: { ...devices['Desktop Chrome'], trace: 'off', screenshot: 'off' },
  webServer: [
    {
      command: `npx next dev -p ${ADMIN}`,
      cwd: 'apps/admin',
      url: `http://localhost:${ADMIN}/reset-password`,
      timeout: 180_000,
      reuseExistingServer: !process.env.CI,
      env: { NEXT_TELEMETRY_DISABLED: '1' },
    },
    {
      command: `npx next dev -p ${FIXTURE}`,
      cwd: 'tests/router-proof/fixture',
      url: `http://localhost:${FIXTURE}/other`,
      timeout: 180_000,
      reuseExistingServer: !process.env.CI,
      env: { NEXT_TELEMETRY_DISABLED: '1' },
    },
  ],
});
