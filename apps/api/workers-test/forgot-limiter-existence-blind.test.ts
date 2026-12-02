/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * Register row 769 follow-up on the production runtime (M11, rule 24): the limiters of POST /auth/forgot-password are blind to whether
 * the address has an account. Through the built Worker (the real AuthState Durable Object counters, a Durable Object store with one
 * registered customer): a repeated UNKNOWN address and a repeated KNOWN one each get 429 on the SAME call number with byte-identical
 * bodies, from a new source IP on every call. The node twin is tests/unit/forgot-limiter-existence-blind.test.ts (fast, plus the
 * source / key guard); this one proves it on the runtime and store production uses. Nothing is stubbed or lowered: 8 calls each
 * (the per-account budget is 3 an hour, the address-wide one 6), the two subjects run side by side.
 *
 * Run: npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/forgot-limiter-existence-blind.test.ts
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
const freshIp = () => `10.94.${(ip >> 8) & 255}.${ip++ & 255}`;

async function forgot(body: Record<string, unknown>) {
  // a NEW source IP every call: the per-IP limiters must not be what trips
  const res = await e.API.fetch(`${BASE}/auth/forgot-password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': freshIp() },
    body: JSON.stringify(body),
  });
  return { status: res.status, hex: Buffer.from(await res.arrayBuffer()).toString('hex') };
}

describe.skipIf(e.E2E_DB === '1')('forgot-password limiters on workerd are existence-blind', () => {
  let storeId = '';
  const KNOWN = 'blind-known@exit-test.invalid';
  const UNKNOWN = 'blind-nobody@exit-test.invalid';

  it('fixture: a Durable Object store with one registered customer', async () => {
    await applyD1Migrations(e.PLATFORM_DB as never, e.TEST_PLATFORM_MIGRATIONS as never);
    for (const p of DEFAULT_PLAN_SEEDS)
      await (e.PLATFORM_DB as any)
        .prepare(
          'INSERT OR IGNORE INTO plans (id, code, name_en, name_ar, feature_tier, limits) VALUES (?1, ?2, ?3, ?4, ?5, ?6)'
        )
        .bind(`plan-${p.code}`, p.code, p.nameEn, p.nameAr, p.featureTier, JSON.stringify(p.limits))
        .run();
    for (const [i, k] of MARKER_KEYS.entries())
      await (e.PLATFORM_DB as any)
        .prepare(
          'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')'
        )
        .bind(`fp-blind-marker-${i}`, k)
        .run();
    const created = await e.API.fetch('https://api.ebda.app/__dev/create-store', {
      method: 'POST',
      body: JSON.stringify({
        ownerId: 'owner-blind',
        name: 'Blind Shop',
        slug: 'blind-shop',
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
        email: KNOWN,
        passwordHash: 'x'.repeat(60),
        firstName: 'Blind',
        lastName: 'Buyer',
        verification: {
          tokenHash: 'b'.repeat(64),
          expiresAt: Date.now() + 3_600_000,
          rowId: 'v-blind',
        },
      })
    );
    expect(reg.ok, JSON.stringify(reg)).toBe(true);
  }, 60_000);

  it('a repeated unknown and a repeated known address 429 on the same call, with identical bytes', async () => {
    const CALLS = 8;
    const known: Array<{ status: number; hex: string }> = [];
    const unknown: Array<{ status: number; hex: string }> = [];
    for (let i = 0; i < CALLS; i++) {
      // side by side: each address has its own budget, so the two sequences do not touch each other
      const [k, u] = await Promise.all([
        forgot({ email: KNOWN, storeId }),
        forgot({ email: UNKNOWN, storeId }),
      ]);
      known.push(k);
      unknown.push(u);
    }
    const sig = (c: Array<{ status: number }>) => c.map(x => x.status);
    expect(sig(known)).toEqual(sig(unknown)); // the same status on every call number
    const trip = known.findIndex(c => c.status === 429);
    expect(
      trip,
      'the first 429 must be call 4 (3 an hour per account); -1 means the limiter never answered 429'
    ).toBe(3);
    for (let i = 0; i < CALLS; i++) expect(known[i].hex, `call ${i + 1}`).toBe(unknown[i].hex);
    expect(known[0].status).toBe(200);
    expect(known.slice(0, trip).every(c => c.status === 200)).toBe(true);
  }, 240_000);
});
