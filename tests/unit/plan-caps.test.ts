/**
 * PLAN-CAPS-1216 (Ahmad, money/cost): product and storage ceilings on every PAID plan, for all stores, existing and new.
 *   basic 500 products / 2048 MB, growth 5000 / 20480, business 50000 / 102400.
 * One list (PLAN_CAPS) feeds the seeds, both data migrations (Postgres and the platform D1), the pricing copy and the over-cap report; this file pins every copy.
 * A store already over a cap keeps its data and cannot add more: that is `assertWithinLimit` (`used + delta > limit`), pinned in plan-limit-boundary.test.ts.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PLAN_SEEDS, PLAN_CAPS, planLimitsSchema } from '@ebda/shared';
import { PLANS, comparisonRows, limitText } from '../../apps/marketing/src/lib/plans';
import { planCapsReport } from '../../apps/api/src/services/plan-caps-report';

const ROOT = join(__dirname, '../..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const CODES = ['basic', 'growth', 'business'] as const;

describe('the numbers', () => {
  it('are the ones Ahmad set', () => {
    expect(PLAN_CAPS).toEqual({
      basic: { maxProducts: 500, maxStorageMb: 2048 },
      growth: { maxProducts: 5000, maxStorageMb: 20480 },
      business: { maxProducts: 50000, maxStorageMb: 102400 },
    });
  });
  it('the seeds carry them on the three public plans and leave the hidden rows alone', () => {
    const seed = (c: string) => DEFAULT_PLAN_SEEDS.find(p => p.code === c)!.limits;
    for (const c of CODES) {
      expect(seed(c).maxProducts, c).toBe(PLAN_CAPS[c].maxProducts);
      expect(seed(c).maxStorageMb, c).toBe(PLAN_CAPS[c].maxStorageMb);
    }
    // hidden compatibility rows: untouched (free 50 / 500, pro 5000 / 20000, comped and founding_free unlimited)
    expect([seed('free').maxProducts, seed('free').maxStorageMb]).toEqual([50, 500]);
    expect([seed('pro').maxProducts, seed('pro').maxStorageMb]).toEqual([5000, 20000]);
    for (const c of ['comped', 'founding_free'])
      expect([seed(c).maxProducts, seed(c).maxStorageMb], c).toEqual([null, null]);
    for (const p of DEFAULT_PLAN_SEEDS)
      expect(planLimitsSchema.safeParse(p.limits).success, p.code).toBe(true);
  });
});

describe('both data migrations set exactly these numbers on exactly these three rows', () => {
  const pg = read('packages/database/prisma/migrations/20261216100000_plan_caps/migration.sql');
  const d1 = read('packages/cf-schema/migrations/platform/0025_plan_caps.sql');
  const block = (sql: string, code: string) =>
    sql.split('-- PLAN-CAP:').find(b => b.startsWith(`${code}\n`)) ?? '';

  it('Postgres: a jsonb merge per plan (every other key kept), nothing deleted', () => {
    for (const c of CODES) {
      const b = block(pg, c);
      expect(b, c).toContain(`WHERE code = '${c}'`);
      expect(b, c).toContain(`'${JSON.stringify(PLAN_CAPS[c])}'::jsonb`);
      expect(b, c).toMatch(/limits = limits \|\|/);
    }
    expect(pg).not.toMatch(/\b(DELETE|DROP|ALTER|TRUNCATE)\b/i);
    expect(pg).not.toMatch(/'(free|pro|comped|founding_free)'/);
    expect(pg).not.toMatch(/store_subscriptions/i);
  });
  it('platform D1: json_set of the two keys per plan, every other key kept, nothing deleted', () => {
    for (const c of CODES) {
      const b = block(d1, c);
      expect(b, c).toContain(`WHERE "code" = '${c}'`);
      expect(b, c).toContain(
        `'$.maxProducts', ${PLAN_CAPS[c].maxProducts}, '$.maxStorageMb', ${PLAN_CAPS[c].maxStorageMb}`
      );
      expect(b, c).toContain('json_set("limits"');
    }
    expect(d1).not.toMatch(/\b(DELETE|DROP|ALTER|TRUNCATE)\b/i);
    expect(d1).not.toMatch(/'(free|pro|comped|founding_free)'/);
    expect(d1).not.toMatch(/store_subscriptions/i);
  });
  it('has a rollback that puts both back to unlimited', () => {
    const f = 'docs/rollback/20261216100000_plan_caps.rollback.sql';
    expect(existsSync(join(ROOT, f))).toBe(true);
    expect(read(f)).toContain('"maxProducts":null,"maxStorageMb":null');
  });
});

describe('the pricing copy says the numbers, in Arabic and English', () => {
  it('limitText for the products and storage lines', () => {
    const basic = PLANS.find(p => p.id === 'basic')!.limits;
    expect(limitText('en', 'maxProducts', basic)).toBe('Up to 500 products');
    expect(limitText('ar', 'maxProducts', basic)).toBe('لحد 500 منتج');
    expect(limitText('en', 'maxStorageMb', basic)).toBe('2 GB storage');
    expect(limitText('ar', 'maxStorageMb', basic)).toBe('مساحة 2 جيجا');
    // an unlimited row (comped) still reads as unlimited: the words are only for a null
    expect(limitText('en', 'maxProducts', { ...basic, maxProducts: null })).toBe(
      'Unlimited products'
    );
  });
  it('no public plan card or comparison row promises unlimited products or storage', () => {
    for (const locale of ['en', 'ar'] as const) {
      for (const plan of PLANS)
        for (const line of plan.features[locale])
          expect(line, `${plan.id} ${locale}`).not.toMatch(/Unlimited products|منتجات من غير حد/);
      const rows = comparisonRows(locale);
      const products = rows.find(r => r.label === (locale === 'ar' ? 'المنتجات' : 'Products'))!;
      expect(products.cells).toEqual(
        CODES.map(c => String(PLAN_CAPS[c].maxProducts.toLocaleString('en-US')))
      );
      const storage = rows.find(
        r =>
          r.label ===
          (locale === 'ar' ? 'مساحة التخزين (صور وفيديو)' : 'Storage (images and video)')
      )!;
      expect(storage.cells).toEqual(
        locale === 'ar' ? ['2 جيجا', '20 جيجا', '100 جيجا'] : ['2 GB', '20 GB', '100 GB']
      );
    }
  });
  it('Basic card names its product cap as its third line', () => {
    expect(PLANS.find(p => p.id === 'basic')!.features.en).toContain('Up to 500 products');
    expect(PLANS.find(p => p.id === 'basic')!.features.ar).toContain('لحد 500 منتج');
  });
  it('the help article table and the over-a-limit paragraph match the numbers (en + ar)', () => {
    const en = read('apps/help/content/en/plans-and-billing.mdx');
    const ar = read('apps/help/content/ar/plans-and-billing.mdx');
    expect(en).toMatch(/\| Products\s+\|\s+500 \|\s+5,000 \|\s+50,000 \|/);
    expect(en).toMatch(/\| Storage \(images and video\)\s+\|\s+2 GB \|\s+20 GB \|\s+100 GB \|/);
    expect(en).toContain('nothing is deleted or hidden');
    expect(ar).toMatch(/\| المنتجات\s+\|\s+500 \|\s+5,000 \|\s+50,000 \|/);
    expect(ar).toContain('مفيش حاجة بتتمسح ولا بتتخفي');
    expect(en).not.toMatch(/Products\s+\|\s+Unlimited/);
  });
});

describe('the read-only over-cap report', () => {
  const usage: Record<string, [number, number]> = {
    a: [700, 100], // basic, over products (1.4 x)
    b: [10, 3000], // basic, over storage
    c: [499, 2048], // basic, exactly at both: not over
    d: [6500, 25000], // growth, over both (1.3 x)
    e: [60000, 50], // business, over products (1.2 x)
    f: [9_999_999, 9_999_999], // comped: no cap
    g: [1, 1], // unreadable plan
    h: [1, 1], // usage unreadable
  };
  const plans: Record<string, string | null> = {
    a: 'basic',
    b: 'basic',
    c: 'basic',
    d: 'growth',
    e: 'business',
    f: 'comped',
    g: null,
    h: 'growth',
  };
  const calls: string[] = [];
  const deps = {
    plan: async (id: string) => (calls.push(`plan:${id}`), plans[id] ?? null),
    usage: async (id: string, key: 'maxProducts' | 'maxStorageMb') => {
      calls.push(`usage:${id}:${key}`);
      if (id === 'h') return null;
      return usage[id]![key === 'maxProducts' ? 0 : 1];
    },
  };

  it('lists only the stores over a NEW cap, with their numbers, worst first; unknown is never zero', async () => {
    const r = await planCapsReport(Object.keys(usage), deps, 3);
    expect(r.scanned).toBe(8);
    expect(r.uncapped).toBe(1);
    expect(r.unreadable.sort()).toEqual(['g', 'h']);
    expect(r.over.map(x => x.storeId)).toEqual(['a', 'd', 'e', 'b']); // products over cap, worst first (1.4, 1.3, 1.2), then the storage-only store
  });
  it('the row carries store, plan, products and storage next to the caps', async () => {
    const r = await planCapsReport(['a', 'b', 'c'], deps);
    expect(r.over.find(x => x.storeId === 'a')).toEqual({
      storeId: 'a',
      plan: 'basic',
      products: 700,
      productsCap: 500,
      storageMb: 100,
      storageCapMb: 2048,
      overProducts: true,
      overStorage: false,
    });
    expect(r.over.find(x => x.storeId === 'b')).toMatchObject({
      overProducts: false,
      overStorage: true,
      storageMb: 3000,
    });
    expect(r.over.find(x => x.storeId === 'c')).toBeUndefined();
    expect(r.caps).toBe(PLAN_CAPS);
  });
  it('only reads: the dependencies are a plan lookup and a usage count, nothing else', () => {
    const src = read('apps/api/src/services/plan-caps-report.ts');
    expect(src).not.toMatch(
      /\.(create|update|upsert|delete|insert|set)\(|\bUPDATE\b|\bINSERT\b|\bDELETE\b/
    );
  });
  it('the route is super-admin only and loads the service on first use (no startup cost)', () => {
    const route = read('apps/api/src/routes/admin.routes.ts');
    const at = route.indexOf("'/super-admin/plan-caps-report'");
    expect(at).toBeGreaterThan(0);
    const body = route.slice(at, at + 1500);
    expect(body).toContain("requireRole('super_admin')");
    expect(body).toContain("await import('../services/plan-caps-report.js')");
    expect(route).not.toMatch(/^import .* from '..\/services\/plan-caps-report/m);
  });
});
