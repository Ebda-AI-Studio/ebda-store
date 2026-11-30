/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * Rulings DOMAINS-1130-B / MYEBDA-LAYOUT-1 / CORS-TB-1 on the PRODUCTION runtime (workerd + the real platform D1 store directory):
 * the `<slug>.myebda.com` store zone.
 *
 *  - `API` = the BUILT Worker with the flag OFF (production default): a store's `.ebda.app` host resolves and is CORS-allowed, its
 *    `.myebda.com` host is a 404 and gets no CORS headers (nothing about the zone is trusted until EBDA_STORE_ZONE_ENABLED);
 *  - `API_ZONE` = the SAME bundle with EBDA_STORE_ZONE_ENABLED=true (vitest.workers.config.mts): two stores A and B, each new-zone
 *    host resolves to ITS store only (never the other, never a default store), reserved / apex / multi-label / look-alike hosts
 *    resolve to nothing and get no CORS headers, and a merchant identity from a store origin on the new zone is no identity at all
 *    (same-tenant credentialed CORS, Ruling CORS-TB-1: the origin is recognised as a STORE origin on the new zone).
 *
 *   npm run cf:gen-route-table && npm run cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/store-zone-myebda.test.ts
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import {
  DEFAULT_PLAN_SEEDS,
  hstsValueForHost,
  ownZones,
  parseStoreHost,
  validateStoreSlug,
} from '@ebda/shared';
import { accessToken } from './helpers';

const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  API_ZONE: { fetch(u: string, i?: RequestInit): Promise<Response> };
  PLATFORM_DB: {
    prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } };
  };
  TEST_PLATFORM_MIGRATIONS: unknown[];
};

// Same platform D1 bootstrap as workers-test/tenant-isolation.test.ts (the store directory the host lookup reads).
beforeAll(async () => {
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
  for (const [i, k] of [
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
  ].entries())
    await e.PLATFORM_DB.prepare(
      'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')'
    )
      .bind(`zone-marker-${i}`, k)
      .run();
});

const ip = () => `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;

async function createStore(
  w: { fetch(u: string, i?: RequestInit): Promise<Response> },
  ownerId: string,
  name: string,
  slug: string
): Promise<string> {
  const r = await w.fetch('https://api.ebda.app/__dev/create-store', {
    method: 'POST',
    body: JSON.stringify({ ownerId, name, slug, operator: true }),
  });
  expect(r.status).toBe(200);
  return ((await r.json()) as { id: string }).id;
}

const resolveHost = (w: { fetch(u: string, i?: RequestInit): Promise<Response> }, host: string) =>
  w.fetch('https://api.ebda.app/api/v1/public/store/resolve', {
    headers: { 'x-store-domain': host, 'cf-connecting-ip': ip() },
  });

const corsOrigin = async (
  w: { fetch(u: string, i?: RequestInit): Promise<Response> },
  origin: string
) =>
  (
    await w.fetch('https://api.ebda.app/health', {
      headers: { origin },
    })
  ).headers.get('access-control-allow-origin');

describe('the built Worker, flag OFF (default): nothing about myebda.com is trusted', () => {
  it('a live store resolves on .ebda.app and is CORS-allowed there; the same slug on .myebda.com is a 404 with no CORS headers', async () => {
    const id = await createStore(e.API, 'owner-zone-off', 'Zone Off', 'zone-off-a');
    const on = await resolveHost(e.API, 'zone-off-a.ebda.app');
    expect(on.status).toBe(200);
    expect(await on.text()).toContain(id);
    const off = await resolveHost(e.API, 'zone-off-a.myebda.com');
    expect(off.status).toBe(404);
    expect(await corsOrigin(e.API, 'https://zone-off-a.ebda.app')).toBe(
      'https://zone-off-a.ebda.app'
    );
    for (const o of ['https://zone-off-a.myebda.com', 'https://myebda.com'])
      expect(await corsOrigin(e.API, o), o).toBeNull();
  });
});

describe('the built Worker, flag ON: two stores, one zone', () => {
  const ids: Record<string, string> = {};
  const A = 'zonez-shop-a';
  const B = 'zonez-shop-b';

  it('each new-zone host resolves to ITS store only; the legacy host is the same tenant', async () => {
    ids[A] = await createStore(e.API_ZONE, 'owner-zone-a', 'Zonez Shop A', A);
    ids[B] = await createStore(e.API_ZONE, 'owner-zone-b', 'Zonez Shop B', B);
    expect(ids[A]).not.toBe(ids[B]);
    for (const [slug, other] of [
      [A, B],
      [B, A],
    ] as const) {
      for (const host of [
        `${slug}.myebda.com`,
        `${slug}.ebda.app`,
        `${slug.toUpperCase()}.MYEBDA.COM`,
      ]) {
        const r = await resolveHost(e.API_ZONE, host);
        expect(r.status, host).toBe(200);
        const text = await r.text();
        expect(text, host).toContain(ids[slug]);
        expect(text, host).not.toContain(ids[other]);
        expect(text, host).not.toContain(other);
      }
    }
  });

  it('reserved, apex, multi-label, empty-label and look-alike hosts resolve to NO store (404, never a default store)', async () => {
    for (const host of [
      'admin.myebda.com',
      'store.myebda.com',
      'www.myebda.com',
      'invite.myebda.com',
      'myebda.com',
      `x.${A}.myebda.com`,
      '.myebda.com',
      `${A}.myebda.com.evil.com`,
      `${A}-myebda.com`,
      `x${A}.myebda.co`,
      'xn--abc.myebda.com',
    ]) {
      const r = await resolveHost(e.API_ZONE, host);
      expect([400, 404], host).toContain(r.status);
      const text = await r.text();
      expect(text, host).not.toContain(ids[A]);
      expect(text, host).not.toContain(ids[B]);
    }
  });

  it('credentialed CORS: only a live store host gets Access-Control-Allow-Origin; reserved / apex / multi-label / look-alike never', async () => {
    for (const o of [`https://${A}.myebda.com`, `https://${B}.myebda.com`, `https://${A}.ebda.app`])
      expect(await corsOrigin(e.API_ZONE, o), o).toBe(o);
    for (const o of [
      'https://admin.myebda.com',
      'https://myebda.com',
      `https://x.${A}.myebda.com`,
      `https://${A}.myebda.com.evil.com`,
      'https://nope-unknown.myebda.com',
      'https://ebda.store',
      `https://${A}.ebda.store`,
    ])
      expect(await corsOrigin(e.API_ZONE, o), o).toBeNull();
  });

  it('CORS-TB-1: a merchant identity sent from a store origin on the new zone is no identity (401); the same token with no Origin is accepted', async () => {
    const tok = await accessToken({
      userId: 'owner-zone-a',
      jti: 'j-zone-a',
      role: 'store_admin',
      storeId: ids[A],
    });
    const call = (origin?: string) =>
      e.API_ZONE.fetch('https://api.ebda.app/api/v1/auth/me', {
        headers: {
          authorization: `Bearer ${tok}`,
          'cf-connecting-ip': ip(),
          ...(origin ? { origin } : {}),
        },
      });
    const fromStoreB = await call(`https://${B}.myebda.com`);
    const fromStoreA = await call(`https://${A}.myebda.com`);
    expect(fromStoreB.status).toBe(401);
    expect(fromStoreA.status).toBe(401);
    expect((await call()).status).not.toBe(401);
  });
});

describe('the built Worker, flag ON: a store that already holds a now-reserved slug', () => {
  // Creation refuses `shop` now, so the row is seeded straight into the platform directory (the same table the host lookup reads).
  const ID = '5a5a5a5a-0000-4000-8000-000000000001';
  beforeAll(async () => {
    await e.PLATFORM_DB.prepare(
      "INSERT OR REPLACE INTO stores (id, name, slug, owner_id, status, storage_backend) VALUES (?1, 'Old Shop', 'shop', 'owner-old-shop', 'active', 'do')"
    )
      .bind(ID)
      .run();
  });
  it('keeps serving on its legacy host (CORS allowed) and is a 404 with no CORS on the zone host', async () => {
    // CORS is decided from the directory row alone (a seeded row has no store data, so the resolve body itself is not asserted).
    expect(await corsOrigin(e.API_ZONE, 'https://shop.ebda.app')).toBe('https://shop.ebda.app');
    expect((await resolveHost(e.API_ZONE, 'shop.myebda.com')).status).toBe(404);
    expect(await corsOrigin(e.API_ZONE, 'https://shop.myebda.com')).toBeNull();
  });
});

describe('reserved words and HSTS on the production runtime', () => {
  it('a reserved word is refused as a slug and resolves to no store on the zone', () => {
    process.env.EBDA_STORE_ZONE_ENABLED = 'true';
    try {
      for (const w of ['admin', 'checkout', 'invite', 'go', 'shop', 'test', 'preview']) {
        expect(validateStoreSlug(w).ok, w).toBe(false);
        expect(parseStoreHost(`${w}.myebda.com`), w).toEqual({ kind: 'invalid' });
      }
    } finally {
      delete process.env.EBDA_STORE_ZONE_ENABLED;
    }
  });
  it('HSTS own zones come from the brand config, not a literal', () => {
    expect(ownZones()).toEqual(['ebda.app', 'myebda.com', 'ebdaaistudio.com']);
    expect(hstsValueForHost('amelia.myebda.com')).toContain('includeSubDomains');
    expect(hstsValueForHost('myebda.com.evil.com')).toBe('max-age=31536000');
  });
});
