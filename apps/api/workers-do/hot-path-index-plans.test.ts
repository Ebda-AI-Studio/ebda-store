/**
 * Store migration 0021 on workerd's own SQLite. The statements are what prisma-lite sends for the two hourly sweeps and the
 * price ceiling; tests/unit/hot-path-indexes.test.ts drives the real code against the same indexes on node.
 */
import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { LIVE, SAME_CONTACT } from '../../../packages/repo/src/do/checkout';

const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };

const statements: Array<[index: string, sql: string]> = [
  [
    'orders_sweep_unpaid_idx',
    `SELECT t0.id FROM orders t0 WHERE t0.store_id = ? AND t0.status = ? AND t0.payment_status = ? AND t0.payment_gateway_abandoned_at IS NULL AND t0.deleted_at IS NULL AND (t0.created_at < ?) ORDER BY t0.created_at ASC NULLS LAST, t0.id LIMIT ?`,
  ],
  [
    'orders_fanout_unfinished_idx',
    `SELECT t0.id FROM orders t0 WHERE t0.store_id = ? AND (t0.status_fanout_claimed_at < ? AND t0.status_fanout_claimed_at > ?) AND t0.status_fanout_completed_at IS NULL AND (t0.status_fanout_requested_status IS NOT NULL) AND t0.deleted_at IS NULL ORDER BY t0.status_fanout_claimed_at ASC NULLS LAST, t0.id LIMIT ?`,
  ],
  [
    'orders_fanout_unclaimed_idx',
    `SELECT t0.id FROM orders t0 WHERE t0.store_id = ? AND t0.status_fanout_claimed_at IS NULL AND (t0.status_fanout_requested_at < ? AND t0.status_fanout_requested_at > ?) AND (t0.status IN (SELECT value FROM json_each(?))) AND t0.deleted_at IS NULL ORDER BY t0.status_fanout_requested_at ASC NULLS LAST, t0.id LIMIT ?`,
  ],
  [
    'orders_coupon_uses_idx',
    `SELECT count(*) AS n FROM orders WHERE store_id = ? AND deleted_at IS NULL AND ${LIVE} AND coupon_code = ? AND ${SAME_CONTACT}`,
  ],
  [
    'product_variants_price_idx',
    `SELECT t0.price FROM product_variants t0 WHERE (t0.price IS NOT NULL) AND EXISTS (SELECT 1 FROM products t1 WHERE t1.id = t0.product_id AND t1.store_id = ? AND t1.status = ? AND t1.deleted_at IS NULL AND t1.audience = ?) ORDER BY t0.price DESC NULLS FIRST, t0.id LIMIT ?`,
  ],
];

describe('hot-path indexes on a real store object', () => {
  it.each(statements)('%s is what its statement goes through', async (index, sql) => {
    const stub = e.STORE_DO.get(e.STORE_DO.idFromName('hot-path-plans'));
    const values = Array.from({ length: sql.split('?').length - 1 }, () => 1);
    const plan = await runInDurableObject(stub, (_i, state) =>
      state.storage.sql.exec(`EXPLAIN QUERY PLAN ${sql}`, ...values).toArray()
    );
    expect(plan.map(row => row.detail).join(' | ')).toContain(index);
  });
});
