/**
 * A scheduled plan change is a SET of columns. The clear helper must cover every `pending*` column of
 * store_subscriptions, so adding a column without adding it to the set fails here (not in production as a wrong amount).
 */
import { getTableColumns } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { storeSubscriptions } from '../../packages/cf-schema/src/platform/schema.generated';
import { CLEAR_PENDING_PLAN_CHANGE } from '../../apps/api/src/services/billing/pending-change';

describe('CLEAR_PENDING_PLAN_CHANGE', () => {
  it('names every pending* column of store_subscriptions, each cleared to null', () => {
    const pending = Object.keys(getTableColumns(storeSubscriptions))
      .filter(k => k.startsWith('pending'))
      .sort();
    expect(pending.length).toBeGreaterThan(0);
    expect(Object.keys(CLEAR_PENDING_PLAN_CHANGE).sort()).toEqual(pending);
    expect(Object.values(CLEAR_PENDING_PLAN_CHANGE).every(v => v === null)).toBe(true);
  });
});

describe('every writer that ends a scheduled change uses the set', () => {
  const root = path.resolve(__dirname, '../../apps/api/src');
  const walk = (d: string): string[] =>
    fs.readdirSync(d, { withFileTypes: true }).flatMap(e => {
      const p = path.join(d, e.name);
      return e.isDirectory()
        ? walk(p)
        : /\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name)
          ? [p]
          : [];
    });
  // downgradeToFree is owned by open PR #1067, which clears the interval beside the plan there. Drop this entry once it merges.
  const ALLOWED_BARE = new Map([['services/billing/subscription-billing.service.ts', 1]]);

  it('no `pendingPlanCode: null` outside the constant unless pendingBillingInterval is cleared beside it', () => {
    const bare: Record<string, number> = {};
    for (const f of walk(root)) {
      const lines = fs.readFileSync(f, 'utf8').split('\n');
      lines.forEach((l, i) => {
        if (!/pendingPlanCode:\s*null/.test(l)) return;
        const near = lines.slice(Math.max(0, i - 2), i + 4).join('\n');
        if (/pendingBillingInterval:\s*null/.test(near)) return;
        const rel = path.relative(root, f);
        if (rel === 'services/billing/pending-change.ts') return;
        bare[rel] = (bare[rel] ?? 0) + 1;
      });
    }
    for (const [rel, n] of Object.entries(bare))
      expect(n, `${rel}: use ...CLEAR_PENDING_PLAN_CHANGE`).toBeLessThanOrEqual(
        ALLOWED_BARE.get(rel) ?? 0
      );
  });
});
