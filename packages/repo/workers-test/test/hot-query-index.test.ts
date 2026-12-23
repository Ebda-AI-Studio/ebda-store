/**
 * SCALE-31 F: the busiest store reads answer from an index, on a real Durable Object. A full table scan bills every row of
 * the table on every page view. `json_each` scans are the id list of a relation load, not a table.
 */
import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { HOT_QUERIES } from '../src/hot-queries';

const plansOf = async (name: string, drop?: string): Promise<Record<string, string[]>> => {
  const stub = env.LITE_DO.get(env.LITE_DO.idFromName(`${name}-${Math.random()}`)) as any;
  return stub.hotQueryPlans(drop);
};
const tableScans = (plan: string[]) => plan.filter(line => /^SCAN (?!json_each\b)\S+/.test(line));

describe('hot store queries use an index', () => {
  it('none of them scans a table', async () => {
    const plans = await plansOf('hot');
    expect(Object.keys(plans).sort()).toEqual(Object.keys(HOT_QUERIES).sort());
    for (const [name, plan] of Object.entries(plans)) {
      expect(plan.length, name).toBeGreaterThan(0);
      expect(tableScans(plan), `${name}: ${plan.join(' | ')}`).toEqual([]);
    }
  });

  it('the check sees a scan when the index is gone', async () => {
    const plans = await plansOf('hot-dropped', 'order_items_order_id_idx');
    expect(tableScans(plans['admin: orders, newest first']!).length).toBeGreaterThan(0);
  });
});
