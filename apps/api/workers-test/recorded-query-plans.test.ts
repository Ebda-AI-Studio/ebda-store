/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * Register row 4062: the reads the REAL routes send to a store's Durable Object do not walk a whole table. A walked table
 * bills every row of it on every page view.
 *
 * The built Worker on workerd (`API_ZONE`, whose StoreDO records each read: SQL_RECORDER in vitest.workers.config.mts).
 * The route is driven through the real API, then SQLite is asked for the plan of every statement it sent. It fails on a
 * SCAN, and on an index search narrowed by `store_id` alone (every row of this one-store table). It does not prove a read
 * is cheap: one narrowed by store and status still reads every matching row. One URL so far, the shop's product list, first
 * page: no search, category or price sort. packages/repo/workers-test/test/hot-query-index.test.ts still covers others.
 *
 * Run: npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/recorded-query-plans.test.ts
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { DEFAULT_PLAN_SEEDS } from '@ebda/shared';

type Read = { query: string; plan: string[] };

const e = env as unknown as {
  API_ZONE: { fetch(u: string, i?: RequestInit): Promise<Response> };
  PLATFORM_DB: {
    prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } };
  };
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO_ZONE: {
    idFromName(n: string): unknown;
    get(id: unknown): {
      forgetReads(): Promise<void>;
      readPlans(): Promise<Read[]>;
      dropIndexesOf(table: string): Promise<void>;
      seedRows(statements: string[]): Promise<void>;
    };
  };
};

const BASE = 'https://api.ebda.app/api/v1';

/** Tables a read may scan, and why. A new line here needs its reason. */
const FINE: Record<string, string> = {
  store_profile: 'one row in each StoreDO',
  store_config:
    'one row per store: store_id alone is its primary key (packages/cf-schema/migrations/store/0001_init.sql)',
};

/** The product list's filter options, as the engine writes it. */
const FILTER_OPTIONS =
  'SELECT t0.* FROM "product_options" t0 WHERE EXISTS (SELECT 1 FROM "products" t1 WHERE t1."id" = t0."product_id" AND t1."store_id" = ? AND t1."status" = ? AND t1."deleted_at" IS NULL AND t1."audience" = ?) ORDER BY t0."position" ASC NULLS LAST';

/** One table excused in ONE statement. Any other walk of that table still fails. */
const FINE_IN: Record<string, { table: string; why: string }> = {
  [FILTER_OPTIONS]: {
    table: 'product_options',
    why: "walks the options of every product, hidden ones too. The live ones are needed anyway, so a narrower read would save only the hidden rows. The cost grows with the shop's catalogue.",
  },
};

/** `table: plan line <= statement` for every walk of a table that is not in FINE. SQLite names the alias, not the table. */
function scans(reads: Read[]): string[] {
  return reads.flatMap(({ query, plan }) => {
    const names = new Map<string, string>();
    for (const [, table, alias] of query.matchAll(/\b(?:FROM|JOIN)\s+"(\w+)"(?:\s+(\w+))?/g)) {
      if (!table) continue;
      names.set(table, table);
      if (alias) names.set(alias, table);
    }
    return plan.flatMap(line => {
      const name = (/^SCAN (\S+)/.exec(line) ??
        /^SEARCH (\S+) USING (?:COVERING )?INDEX \S+ \(store_id=\?\)/.exec(line))?.[1];
      if (!name || /VIRTUAL TABLE/.test(line)) return [];
      // not tables: the id list of a relation load, a constant row, a subquery's own result
      if (/^(json_each|CONSTANT|SUBQUERY|\()/.test(name)) return [];
      const table = names.get(name) ?? name;
      if (table in FINE || FINE_IN[query]?.table === table) return [];
      return [`${table}: ${line} <= ${query}`];
    });
  });
}

/** A new store with one product: nothing about it is cached yet, so its first list is read from the StoreDO. */
async function shop(slug: string) {
  const created = await e.API_ZONE.fetch('https://api.ebda.app/__dev/create-store', {
    method: 'POST',
    body: JSON.stringify({ ownerId: `owner-${slug}`, name: slug, slug, operator: true }),
  });
  expect(created.status).toBe(200);
  const storeId = ((await created.json()) as { id: string }).id;
  const now = Date.now();
  const productId = crypto.randomUUID();
  const seeded = await e.API_ZONE.fetch(`${BASE}/internal/store-do/${storeId}/seed`, {
    method: 'POST',
    headers: {
      authorization: 'Bearer workers-test-seed-token',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      products: [
        {
          id: productId,
          storeId,
          name: 'Planned Product',
          slug: 'planned-product',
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
  const stub = e.STORE_DO_ZONE.get(e.STORE_DO_ZONE.idFromName(storeId));
  // one image, variant and category: nothing is asked below an empty relation, so those reads would never be seen
  await stub.seedRows([
    `INSERT INTO product_images (id, product_id, url) VALUES ('img-${productId}', '${productId}', 'https://media.test/a.jpg')`,
    `INSERT INTO product_variants (id, product_id, title) VALUES ('var-${productId}', '${productId}', 'One size')`,
    `INSERT INTO categories (id, store_id, name, slug) VALUES ('cat-${productId}', '${storeId}', 'Planned', 'planned')`,
    `INSERT INTO product_categories (product_id, category_id) VALUES ('${productId}', 'cat-${productId}')`,
  ]);
  return { storeId, stub };
}

/** The reads of one product list request, with their plans. */
async function productListReads({ storeId, stub }: Awaited<ReturnType<typeof shop>>) {
  await stub.forgetReads();
  const res = await e.API_ZONE.fetch(`${BASE}/public/products?limit=24`, {
    headers: { 'x-store-id': storeId, 'cf-connecting-ip': '10.62.0.1' },
  });
  const body = await res.text();
  expect(res.status, body.slice(0, 300)).toBe(200);
  expect(body).toContain('planned-product');
  const reads = await stub.readPlans();
  // nothing recorded would pass the scan check without looking at anything
  expect(
    reads.filter(r => r.query.includes('"products"')).length,
    'recorded product reads'
  ).toBeGreaterThan(0);
  return reads;
}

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
  ].entries())
    await e.PLATFORM_DB.prepare(
      'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')'
    )
      .bind(`plans-marker-${i}`, k)
      .run();
});

describe('the reads of the real routes walk no whole table', () => {
  it('a search by store_id alone counts as a walk, a narrower one does not', () => {
    const read = (plan: string) => ({ query: 'SELECT t0.* FROM "products" t0', plan: [plan] });
    expect(scans([read('SEARCH t0 USING INDEX x (store_id=?)')])).toHaveLength(1);
    expect(scans([read('SEARCH t0 USING INDEX x (store_id=? AND status=?)')])).toEqual([]);
  });

  it('the excuse for the filter options covers that statement, not the table', () => {
    const read = (query: string, plan: string) => ({ query, plan: [plan] });
    expect(scans([read(FILTER_OPTIONS, 'SCAN t0')])).toEqual([]);
    expect(scans([read('SELECT t0.* FROM "product_options" t0', 'SCAN t0')])).toHaveLength(1);
    // nor does it cover the other table the same statement reads
    expect(scans([read(FILTER_OPTIONS, 'SCAN t1')])).toHaveLength(1);
  });

  it('the product list walks no table but the excused ones', async () => {
    const reads = await productListReads(await shop('plans-list'));
    expect(scans(reads)).toEqual([]);
  }, 60_000);

  it('the check sees the scan when the products indexes are gone', async () => {
    const dropped = await shop('plans-dropped');
    await dropped.stub.dropIndexesOf('products');
    const found = scans(await productListReads(dropped));
    expect(found.some(line => line.startsWith('products: '))).toBe(true);
  }, 60_000);
});
