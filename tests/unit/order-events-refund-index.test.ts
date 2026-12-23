/**
 * Store migration 0020 indexes the order events that carry a booked refund. SQLite uses a partial index only while a query's
 * status list matches the index's, so the read is written here as the refund rule writes it. The rule itself lands after
 * the index; its own change pins `refundJoinsSql` to this plan.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openSqlite } from '../../packages/repo/test/diff-harness';

const migration = path.resolve(
  __dirname,
  '../../packages/cf-schema/migrations/store/0020_order_events_refund_index.sql'
);
const read = `SELECT e.order_id FROM order_events e
   WHERE e.to_status IN ('partial_refund_recorded', 'partial_return_restored') GROUP BY e.order_id`;

describe('refund events index', () => {
  it('is what the booked-refund read goes through', () => {
    const db = openSqlite();
    const plan = () =>
      (db.prepare(`EXPLAIN QUERY PLAN ${read}`).all() as Array<{ detail: string }>)
        .map(p => p.detail)
        .join('\n');
    expect(plan()).not.toContain('order_events_refund_idx');
    db.exec(fs.readFileSync(migration, 'utf8'));
    expect(plan()).toContain('order_events_refund_idx');
  });
});
