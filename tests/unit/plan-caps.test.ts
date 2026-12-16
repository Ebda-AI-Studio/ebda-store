/**
 * PLAN-CAPS-1216 (Ahmad, money/cost): this change is ONLY the over-cap report (before anything enforces, the owner sees every store the
 * caps would touch). The numbers: basic 500 products / 2048 MB, growth 5000 / 20480, business 50000 / 102400.
 * It must enforce nothing: no data migration, no seed change, no pricing copy change. Those ship in the enforcing change, after the report.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PLAN_SEEDS, PLAN_CAPS } from '@ebda/shared';
import { planCapsReport } from '../../apps/api/src/services/plan-caps-report';

const ROOT = join(__dirname, '../..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('the numbers', () => {
  it('are the ones Ahmad set', () => {
    expect(PLAN_CAPS).toEqual({
      basic: { maxProducts: 500, maxStorageMb: 2048 },
      growth: { maxProducts: 5000, maxStorageMb: 20480 },
      business: { maxProducts: 50000, maxStorageMb: 102400 },
    });
  });
});

describe('the report enforces nothing', () => {
  it('the seeds still say unlimited products and storage on the three public plans', () => {
    for (const c of ['basic', 'growth', 'business']) {
      const l = DEFAULT_PLAN_SEEDS.find(p => p.code === c)!.limits;
      expect([c, l.maxProducts, l.maxStorageMb]).toEqual([c, null, null]);
    }
  });
  it('there is no plan caps data migration (it ships after the report has been seen)', () => {
    const files = readdirSync(join(ROOT, 'packages/cf-schema/migrations/platform'));
    expect(files.filter(f => /plan_caps/i.test(f))).toEqual([]);
    expect(
      existsSync(join(ROOT, 'packages/database/prisma/migrations/20261216100000_plan_caps'))
    ).toBe(false);
  });
  it('the pricing copy and the help article carry no cap numbers yet', () => {
    expect(read('apps/marketing/src/lib/plans.ts')).not.toMatch(/PLAN_CAPS|case 'maxProducts'/);
    expect(read('apps/help/content/en/plans-and-billing.mdx')).not.toMatch(/\|\s+50,000 \|/);
  });
  it('nothing outside the report and the seeds file reads PLAN_CAPS', () => {
    const users = readdirSync(join(ROOT, 'apps/api/src'), { recursive: true })
      .map(String)
      .filter(f => f.endsWith('.ts') && /PLAN_CAPS/.test(read(`apps/api/src/${f}`)));
    expect(users).toEqual(['services/plan-caps-report.ts']);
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
    expect(body).toContain('adminReadLimiter');
    expect(body).toContain("await import('../services/plan-caps-report.js')");
    expect(route).not.toMatch(/^import .* from '..\/services\/plan-caps-report/m);
  });
});
