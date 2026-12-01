/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * Register row 765 on the production runtime (M11): POST /auth/forgot-password holds EVERY answer to the fixed floor, measured
 * from before the limiters: a found customer of a Durable Object store, an unknown address on that store, a store-less (platform)
 * address, and a limiter's own 429. The hold is a timer, which workerd schedules differently from node, so node proves nothing.
 *
 * Run: npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/forgot-password-floor.test.ts
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';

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
const FLOOR_MS = 2000; // FORGOT_PASSWORD_MIN_MS default (lib/min-response-time.ts)
const SLACK_MS = 50; // the clock is read on both sides of a service-binding hop
type DoAnswer = { ok: true; json: string } | { ok: false; code: string; message?: string };
const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  E2E_DB: string;
  PLATFORM_DB: unknown;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: {
    idFromName(n: string): unknown;
    get(id: unknown): { authOp(storeId: string, op: string, argsJson: string): Promise<DoAnswer> };
  };
};
const BASE = 'https://api.ebda.app/api/v1';
let ip = 0;
const freshIp = () => `10.93.${(ip >> 8) & 255}.${ip++ & 255}`;

async function forgot(body: Record<string, unknown>, address = freshIp()) {
  const t0 = performance.now();
  const res = await e.API.fetch(`${BASE}/auth/forgot-password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': address },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, ms: performance.now() - t0 };
}

describe.skipIf(e.E2E_DB === '1')('forgot-password floor on workerd', () => {
  let storeId = '';
  const FOUND = 'floor-found@exit-test.invalid';

  it('fixture: a Durable Object store with one registered customer', async () => {
    await applyD1Migrations(e.PLATFORM_DB as never, e.TEST_PLATFORM_MIGRATIONS as never);
    for (const p of DEFAULT_PLAN_SEEDS)
      await (e.PLATFORM_DB as any)
        .prepare(
          'INSERT OR IGNORE INTO plans (id, code, name_en, name_ar, feature_tier, limits) VALUES (?1, ?2, ?3, ?4, ?5, ?6)'
        )
        .bind(`plan-${p.code}`, p.code, p.nameEn, p.nameAr, p.featureTier, JSON.stringify(p.limits))
        .run();
    // the platform directory markers a created store needs (same fixture as feature-gated-do.test.ts)
    for (const [i, k] of MARKER_KEYS.entries())
      await (e.PLATFORM_DB as any)
        .prepare(
          'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')'
        )
        .bind(`fp-marker-${i}`, k)
        .run();
    const created = await e.API.fetch('https://api.ebda.app/__dev/create-store', {
      method: 'POST',
      body: JSON.stringify({
        ownerId: 'owner-floor',
        name: 'Floor Shop',
        slug: 'floor-shop',
        operator: true,
      }),
    });
    expect(created.status).toBe(200);
    storeId = ((await created.json()) as { id: string }).id;
    const reg = await e.STORE_DO.get(e.STORE_DO.idFromName(storeId)).authOp(
      storeId,
      'register',
      JSON.stringify({
        id: crypto.randomUUID(),
        email: FOUND,
        passwordHash: 'x'.repeat(60),
        firstName: 'Floor',
        lastName: 'Buyer',
        verification: {
          tokenHash: 'a'.repeat(64),
          expiresAt: Date.now() + 3_600_000,
          rowId: 'v-floor',
        },
      })
    );
    expect(reg.ok, JSON.stringify(reg)).toBe(true);
  }, 60_000);

  it('found, unknown and store-less addresses all answer 200 with the same body, none before the floor', async () => {
    const found = await forgot({ email: FOUND, storeId });
    const unknown = await forgot({ email: 'floor-nobody@exit-test.invalid', storeId });
    const platform = await forgot({ email: 'floor-platform@exit-test.invalid' });
    console.log(
      `[row 765 workerd] found ${found.ms.toFixed(0)} ms, unknown ${unknown.ms.toFixed(0)} ms, platform ${platform.ms.toFixed(0)} ms`
    );
    for (const r of [found, unknown, platform]) {
      expect(r.status).toBe(200);
      expect(r.ms).toBeGreaterThanOrEqual(FLOOR_MS - SLACK_MS);
    }
    expect(found.text).toBe(unknown.text);
    expect(found.text).toBe(platform.text);
  }, 60_000);

  it('a limiter 429 is held to the floor too', async () => {
    const address = freshIp();
    const email = 'floor-spray@exit-test.invalid';
    const seen: Array<{ status: number; ms: number }> = [];
    for (let i = 0; i < 8 && !seen.some(r => r.status === 429); i++) {
      const r = await forgot({ email }, address);
      seen.push({ status: r.status, ms: r.ms });
    }
    console.log(`[row 765 workerd] ${seen.map(r => `${r.status}@${r.ms.toFixed(0)}`).join(' ')}`);
    expect(
      seen.some(r => r.status === 429),
      'the limiter never answered 429'
    ).toBe(true);
    for (const r of seen) expect(r.ms).toBeGreaterThanOrEqual(FLOOR_MS - SLACK_MS);
  }, 120_000);
});
