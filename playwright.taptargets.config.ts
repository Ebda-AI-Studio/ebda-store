import { defineConfig } from '@playwright/test';

/**
 * Storefront tap-target guard (docs/plans/2026-11-30-storefront-tap-targets.md): every template pack's key pages in a real
 * Chromium at 390 px (touch), 500 px (two packs) and 1280 px (mouse), Arabic and English; fails on any interactive element whose MEASURED hit area is under 44 px.
 *
 * Needs the seeded showroom stores and the stack (CI job `tap-targets` does all of it):
 *   DAHAB_ALL_SHOWROOMS=1 bash scripts/dahab-demo/seed-local-hosts.sh      (LOCAL database only)
 *   API on :4000, `next dev -p 3400` in apps/web with NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1
 *   npx playwright test -c playwright.taptargets.config.ts
 * TAP_REPORT=1 prints every finding instead of failing (used for the before/after numbers). Never reads a production URL.
 */
const PORT = process.env.TAP_PORT ?? '3400';
export default defineConfig({
  testDir: './tests/tap-targets',
  // `.e2e.ts`, not `.spec.ts`: vitest's root include collects every *.spec.ts.
  testMatch: /.*\.e2e\.ts$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 240_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    navigationTimeout: 120_000,
    ...(process.env.TAP_CHANNEL ? { channel: process.env.TAP_CHANNEL } : {}),
  },
});
