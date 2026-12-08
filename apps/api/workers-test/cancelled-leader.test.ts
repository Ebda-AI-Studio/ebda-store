/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * CANCELLED-LEADER-1: a shopper who disconnects while the Worker is inside a SHARED read must not leave the next shoppers
 * of that store waiting on (or failing with) the dead read. Two real requests on workerd: request 1 starts the read and is
 * cancelled; requests 2 and 3 ask for the same thing and must answer 200 within 2 s. Run:
 *   npm run cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/cancelled-leader.test.ts
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';

const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  E2E_DB: string;
  PLATFORM_DB: { prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } } };
  TEST_PLATFORM_MIGRATIONS: unknown[];
};
const BASE = 'https://api.ebda.app/api/v1';
const MARKER_KEYS = [
  'platform_cutover.billing',
  'platform_cutover.access',
  'platform_cutover.platform',
  'platform_cutover.inbox',
  'platform_cutover.ai-usage',
  'platform_cutover.analytics',
  'platform_cutover.payments',
  'platform_cutover.ops',
  'platform_cutover.audit',
  'customer_auth_cutover.__all',
];
let n = 0;
const nextIp = () => `198.52.${(n >> 8) & 255}.${n++ & 255 || 1}`;
const ANSWER_MS = 2_000;

type Shop = { id: string; slug: string; product: string };

async function makeShop(tag: string): Promise<Shop> {
  const slug = `cl-${tag}-${Math.random().toString(36).slice(2, 8)}`;
  const created = await e.API.fetch('https://api.ebda.app/__dev/create-store', {
    method: 'POST',
    body: JSON.stringify({ ownerId: `owner-${slug}`, name: slug, slug, operator: true }),
  });
  expect(created.status).toBe(200);
  const id = ((await created.json()) as { id: string }).id;
  const now = Date.now();
  const product = `${slug}-p0`;
  const seeded = await e.API.fetch(`${BASE}/internal/store-do/${id}/seed`, {
    method: 'POST',
    headers: {
      authorization: 'Bearer workers-test-seed-token',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      products: [
        {
          id: crypto.randomUUID(),
          storeId: id,
          name: 'P0',
          slug: product,
          price: 5000,
          inventory: 10,
          status: 'active',
          createdAt: now,
          updatedAt: now,
        },
      ],
    }),
  });
  expect(seeded.status).toBe(200);
  return { id, slug, product };
}

/** One read as a shopper: `abortAfterMs` cancels it from the client side; the result says what came back. */
async function read(
  path: string,
  shop: Shop,
  opts: { delayMs?: number; abortAfterMs?: number; giveUpMs?: number } = {}
): Promise<{ outcome: string; ms: number }> {
  const ctl = new AbortController();
  const t0 = Date.now();
  const timers: ReturnType<typeof setTimeout>[] = [];
  if (opts.abortAfterMs) timers.push(setTimeout(() => ctl.abort(), opts.abortAfterMs));
  const hung = new Promise<string>(r =>
    timers.push(setTimeout(() => r('HANG'), opts.giveUpMs ?? 6_000))
  );
  const run = (async () => {
    try {
      const res = await e.API.fetch(`${BASE}${path}`, {
        signal: ctl.signal,
        headers: {
          'cf-connecting-ip': nextIp(),
          'x-store-id': shop.id,
          ...(opts.delayMs ? { 'x-dev-authstate-delay-ms': String(opts.delayMs) } : {}),
        },
      });
      const text = await res.text();
      return res.status === 200 ? '200' : `${res.status} ${text.slice(0, 160)}`;
    } catch (err) {
      return `threw ${(err as Error).name}: ${String((err as Error).message).slice(0, 160)}`;
    }
  })();
  const outcome = await Promise.race([run, hung]);
  timers.forEach(clearTimeout);
  return { outcome, ms: Date.now() - t0 };
}

describe.skipIf(e.E2E_DB === '1')('CANCELLED-LEADER-1: a cancelled first reader', () => {
  it('fixture', async () => {
    await applyD1Migrations(e.PLATFORM_DB as never, e.TEST_PLATFORM_MIGRATIONS as never);
    for (const p of DEFAULT_PLAN_SEEDS)
      await e.PLATFORM_DB.prepare(
        'INSERT OR IGNORE INTO plans (id, code, name_en, name_ar, feature_tier, limits, price_monthly_minor, price_yearly_minor) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)'
      )
        .bind(
          `plan-${p.code}`,
          p.code,
          p.nameEn,
          p.nameAr,
          p.featureTier,
          JSON.stringify(p.limits),
          p.priceMonthlyMinor,
          p.priceYearlyMinor
        )
        .run();
    for (const [i, k] of MARKER_KEYS.entries())
      await e.PLATFORM_DB.prepare(
        'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')'
      )
        .bind(`rl-do-marker-${i}`, k)
        .run();
  }, 120_000);

  // 400 ms per AuthState call (DEV_STATS) makes the first read last: the cache lookup ends at ~400 ms and the generation check
  // after it at ~800 ms, so a client that leaves at 600 ms is gone while the shared read is open. (Measured before the fix: a
  // client leaving at 150 or 300 ms, before the read starts, was harmless; one leaving at 500 or 800 ms left requests 2 and 3
  // hanging on both routes.)
  const HOLD_MS = 400;
  const LEAVE_MS = 600;
  const cases: Array<{ name: string; path: (s: Shop) => string; tag: string }> = [
    { name: 'product page', tag: 'p', path: s => `/public/products/${s.product}` },
    {
      name: 'store layout (real store, no response cache)',
      tag: 'l',
      path: s => `/public/stores/${s.id}/layout`,
    },
  ];
  for (const c of cases) {
    it(`${c.name}: request 1 leaves inside the shared read; requests 2 and 3 answer 200 within ${ANSWER_MS} ms`, async () => {
      const shop = await makeShop(c.tag);
      const r1 = await read(c.path(shop), shop, { delayMs: HOLD_MS, abortAfterMs: LEAVE_MS });
      expect(r1.outcome).toMatch(/^threw AbortError/);
      const r2 = await read(c.path(shop), shop, { giveUpMs: 8_000 });
      const r3 = await read(c.path(shop), shop, { giveUpMs: 8_000 });
      expect(r2.outcome, `request 2 took ${r2.ms} ms`).toBe('200');
      expect(r2.ms, 'request 2').toBeLessThan(ANSWER_MS);
      expect(r3.outcome, `request 3 took ${r3.ms} ms`).toBe('200');
      expect(r3.ms, 'request 3').toBeLessThan(ANSWER_MS);
    }, 60_000);
  }
});
