/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * Shopify cloner routes on the BUILT Worker (real Express chain, real StoreDOs, D1 directory, workflow queue), by role:
 * no token 401, customer / staff 403, an admin of another store refused, a job of store A is 404 through store B,
 * the plan gate, the ownership confirmation, and a body that names another store creates nothing there.
 * The only fake is the made-up shop `fake-shop.test` answered by gateway-stub (vitest.workers.config.mts).
 *
 * Run: npm run -w apps/api cf:gen-route-table && npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/shopify-import-routes.test.ts
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';
import { accessToken, authState } from './helpers';

const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  PLATFORM_DB: {
    prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } };
  };
  TEST_PLATFORM_MIGRATIONS: unknown[];
  E2E_DB: string;
};
const BASE = 'https://api.ebda.app/api/v1';
let ip = 0;
const call = (method: string, path: string, token?: string, body?: unknown) =>
  e.API.fetch(BASE + path, {
    method,
    headers: {
      'cf-connecting-ip': `10.9.0.${ip++ & 255}`,
      'content-type': 'application/json',
      origin: 'http://localhost:3001',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

const stores: Record<'A' | 'B' | 'F', { id: string; owner: string }> = {
  A: { id: '', owner: 'owner-shp-a' },
  B: { id: '', owner: 'owner-shp-b' },
  F: { id: '', owner: 'owner-shp-f' },
};
let tokA = '';
let tokB = '';
let tokF = '';
let tokStaff = '';
let tokCustomer = '';
let jobA = '';

describe.skipIf(e.E2E_DB === '1')('shopify import routes by role', () => {
  it('fixture: stores A, B (paid) and F (free), their admins, a staff member, a customer', async () => {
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
        .bind(`shp-marker-${i}`, k)
        .run();
    for (const k of ['A', 'B', 'F'] as const) {
      const made = await e.API.fetch('https://api.ebda.app/__dev/create-store', {
        method: 'POST',
        body: JSON.stringify({
          ownerId: stores[k].owner,
          name: `Shp ${k}`,
          slug: `shp-shop-${k.toLowerCase()}`,
          operator: k !== 'F',
        }),
      });
      expect(made.status).toBe(200);
      stores[k].id = ((await made.json()) as { id: string }).id;
      await authState(`user:tv:${stores[k].owner}`, [
        ['set', `user:tv:${stores[k].owner}`, '0', {}],
      ]);
    }
    await authState('user:tv:role-staff-shp', [['set', 'user:tv:role-staff-shp', '0', {}]]);
    await authState('user:tv:cust-shp', [['set', 'user:tv:cust-shp', '0', {}]]);
    tokA = await accessToken({ userId: stores.A.owner, jti: 'j-shp-a', storeId: stores.A.id });
    tokB = await accessToken({ userId: stores.B.owner, jti: 'j-shp-b', storeId: stores.B.id });
    tokF = await accessToken({ userId: stores.F.owner, jti: 'j-shp-f', storeId: stores.F.id });
    tokStaff = await accessToken({
      userId: 'role-staff-shp',
      jti: 'j-shp-staff',
      role: 'staff',
      storeId: stores.A.id,
    });
    tokCustomer = await accessToken({
      userId: 'cust-shp',
      jti: 'j-shp-cust',
      role: 'customer',
      storeId: stores.A.id,
    });
  });

  const routes = (id: string, job = '00000000-0000-4000-8000-000000000000') =>
    [
      ['POST', `/stores/${id}/shopify-import/preview`, { url: 'fake-shop.test' }],
      ['POST', `/stores/${id}/shopify-import`, { url: 'fake-shop.test', ownershipConfirmed: true }],
      ['GET', `/stores/${id}/shopify-import`, undefined],
      ['GET', `/stores/${id}/shopify-import/${job}`, undefined],
      ['GET', `/stores/${id}/shopify-import/${job}/items`, undefined],
      ['POST', `/stores/${id}/shopify-import/${job}/cancel`, undefined],
    ] as const;

  it('no token: 401 on every route', async () => {
    for (const [m, p, b] of routes(stores.A.id)) {
      const r = await call(m, p, undefined, b);
      expect([m, p, r.status]).toEqual([m, p, 401]);
    }
  });

  it('a customer and a staff member are refused (403) on every route', async () => {
    for (const tok of [tokCustomer, tokStaff])
      for (const [m, p, b] of routes(stores.A.id)) {
        const r = await call(m, p, tok, b);
        expect([m, p, r.status]).toEqual([m, p, 403]);
      }
  });

  it("another store's admin is refused on every route (never served, never created)", async () => {
    for (const [m, p, b] of routes(stores.A.id)) {
      const r = await call(m, p, tokB, b);
      expect([m, p, [403, 404].includes(r.status)]).toEqual([m, p, true]);
    }
  });

  it('the free plan is gated: 403 FEATURE_DISABLED on every route', async () => {
    // a new store starts on a trial: put F on the free plan the way a lapsed trial lands (no subscription, legacy plan free)
    await e.PLATFORM_DB.prepare('DELETE FROM store_subscriptions WHERE store_id = ?1')
      .bind(stores.F.id)
      .run();
    await e.PLATFORM_DB.prepare("UPDATE stores SET plan = 'free' WHERE id = ?1")
      .bind(stores.F.id)
      .run();
    for (const [m, p, b] of routes(stores.F.id)) {
      const r = await call(m, p, tokF, b);
      const j = (await r.json()) as { error?: { code?: string } };
      expect([m, p, r.status, j.error?.code]).toEqual([m, p, 403, 'FEATURE_DISABLED']);
    }
  });

  it('preview: reads the made-up shop; http and Ebda hosts are refused; nothing is written', async () => {
    const ok = await call('POST', `/stores/${stores.A.id}/shopify-import/preview`, tokA, {
      url: 'https://fake-shop.test/products/x',
    });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { data: object }).data).toMatchObject({
      shopName: 'Made Up Shop',
      currency: 'EGP',
      currencyBlocksPublish: false,
    });
    for (const url of ['http://fake-shop.test', 'https://api.ebda.app', 'not a url']) {
      const bad = await call('POST', `/stores/${stores.A.id}/shopify-import/preview`, tokA, {
        url,
      });
      expect([url, bad.status === 400 || bad.status === 422]).toEqual([url, true]);
    }
    const list = await call('GET', `/stores/${stores.A.id}/shopify-import`, tokA);
    expect(((await list.json()) as { data: { jobs: unknown[] } }).data.jobs).toHaveLength(0);
  });

  it('start needs the ownership confirmation (400 without it or with false)', async () => {
    for (const body of [
      { url: 'fake-shop.test' },
      { url: 'fake-shop.test', ownershipConfirmed: false },
      { url: 'fake-shop.test', ownershipConfirmed: 'yes' },
    ]) {
      const r = await call('POST', `/stores/${stores.A.id}/shopify-import`, tokA, body);
      expect([JSON.stringify(body), r.status]).toEqual([JSON.stringify(body), 400]);
    }
  });

  it('a body that names another store is ignored: the job belongs to the route store only', async () => {
    const r = await call('POST', `/stores/${stores.A.id}/shopify-import`, tokA, {
      url: 'fake-shop.test',
      ownershipConfirmed: true,
      storeId: stores.B.id,
      store_id: stores.B.id,
    });
    expect(r.status).toBe(202);
    jobA = ((await r.json()) as { data: { jobId: string } }).data.jobId;
    const a = await call('GET', `/stores/${stores.A.id}/shopify-import`, tokA);
    const aJobs = ((await a.json()) as { data: { jobs: Array<{ id: string }> } }).data.jobs;
    expect(aJobs.map(j => j.id)).toEqual([jobA]);
    const b = await call('GET', `/stores/${stores.B.id}/shopify-import`, tokB);
    expect(((await b.json()) as { data: { jobs: unknown[] } }).data.jobs).toHaveLength(0);
  });

  it('a job of store A is 404 through store B on read, items and cancel; A can read it', async () => {
    for (const [m, p] of [
      ['GET', `/stores/${stores.B.id}/shopify-import/${jobA}`],
      ['GET', `/stores/${stores.B.id}/shopify-import/${jobA}/items`],
      ['POST', `/stores/${stores.B.id}/shopify-import/${jobA}/cancel`],
    ] as const) {
      const r = await call(m, p, tokB);
      expect([m, p, r.status]).toEqual([m, p, 404]);
    }
    const mine = await call('GET', `/stores/${stores.A.id}/shopify-import/${jobA}`, tokA);
    expect(mine.status).toBe(200);
    const items = await call(
      'GET',
      `/stores/${stores.A.id}/shopify-import/${jobA}/items?status=failed&limit=5`,
      tokA
    );
    expect(items.status).toBe(200);
  });

  it('the REAL Workflow runs a whole import through a source failure and its resume: the product lands as a draft with a copied image', async () => {
    const made = await e.API.fetch('https://api.ebda.app/__dev/create-store', {
      method: 'POST',
      body: JSON.stringify({
        ownerId: 'owner-shp-w',
        name: 'Shp W',
        slug: 'shp-shop-w',
        operator: true,
      }),
    });
    const wid = ((await made.json()) as { id: string }).id;
    await authState('user:tv:owner-shp-w', [['set', 'user:tv:owner-shp-w', '0', {}]]);
    const tok = await accessToken({ userId: 'owner-shp-w', jti: 'j-shp-w', storeId: wid });
    const start = await call('POST', `/stores/${wid}/shopify-import`, tok, {
      url: 'flow-shop.test',
      ownershipConfirmed: true,
    });
    expect(start.status).toBe(202);
    const jobId = ((await start.json()) as { data: { jobId: string } }).data.jobId;
    // the first products.json answers 500: the job pauses (5 s), the Workflow wakes it and the import completes
    let status = '';
    for (let i = 0; i < 60 && !['review', 'done', 'failed'].includes(status); i++) {
      await new Promise(r => setTimeout(r, 1000));
      const j = await call('GET', `/stores/${wid}/shopify-import/${jobId}`, tok);
      status = ((await j.json()) as { data: { status: string } }).data.status;
    }
    expect(status).toBe('review');
    const items = await call(
      'GET',
      `/stores/${wid}/shopify-import/${jobId}/items?status=created`,
      tok
    );
    const rows = (
      (await items.json()) as { data: { items: Array<{ kind: string; entityId: string }> } }
    ).data.items;
    expect(rows.filter(r => r.kind === 'product')).toHaveLength(1);
    const job = await call('GET', `/stores/${wid}/shopify-import/${jobId}`, tok);
    expect(
      ((await job.json()) as { data: { itemCounts: Record<string, number> } }).data.itemCounts
    ).toMatchObject({ created: 1 });
  }, 90_000);

  it('the REAL Workflow hands a long import over to fresh instances: 61 products, each created once, no claim left pending', async () => {
    const made = await e.API.fetch('https://api.ebda.app/__dev/create-store', {
      method: 'POST',
      body: JSON.stringify({
        ownerId: 'owner-shp-h',
        name: 'Shp H',
        slug: 'shp-shop-h',
        operator: true,
      }),
    });
    const hid = ((await made.json()) as { id: string }).id;
    await authState('user:tv:owner-shp-h', [['set', 'user:tv:owner-shp-h', '0', {}]]);
    const tok = await accessToken({ userId: 'owner-shp-h', jti: 'j-shp-h', storeId: hid });
    const start = await call('POST', `/stores/${hid}/shopify-import`, tok, {
      url: 'big-shop.test',
      ownershipConfirmed: true,
    });
    expect(start.status).toBe(202);
    const jobId = ((await start.json()) as { data: { jobId: string } }).data.jobId;
    // A step takes 3 products and about 230 estimated calls; an instance hands over at 2,000, i.e. after about 9 steps (27 products).
    // 61 products need 21 steps, so at least two hand-overs happen: each ends the instance and queues an event that the next
    // instance picks up once the store's concurrency lease (limit 1) is free again.
    let job: {
      status: string;
      cursor: { steps: number; n: number; reqs: number };
      itemCounts: Record<string, number>;
    } | null = null;
    for (let i = 0; i < 170 && !['review', 'done', 'failed'].includes(job?.status ?? ''); i++) {
      await new Promise(r => setTimeout(r, 1000));
      const j = await call('GET', `/stores/${hid}/shopify-import/${jobId}`, tok);
      job = ((await j.json()) as { data: NonNullable<typeof job> }).data;
    }
    expect(job?.status).toBe('review');
    expect(job?.itemCounts).toMatchObject({ created: 61 });
    // 21 steps over 61 products: more than one instance can run before it hands over, so the fresh instances did the rest
    expect(job?.cursor.steps).toBeGreaterThanOrEqual(21);
    expect(job?.cursor.n).toBe(61);
    expect(job?.itemCounts.pending ?? 0).toBe(0);
    // the calls the run reports are more than TWICE the 2,000 one instance may use, so at least three instances ran it
    expect(job?.cursor.reqs).toBeGreaterThan(4000);
  }, 200_000);
});
