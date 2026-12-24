/**
 * Row 3304's class: the low-stock number (the dashboard card, and the count the assistant says) leaves deleted products out.
 * A deleted product keeps its status, so `status = 'active'` alone still counted it. The real Durable Object query on SQLite.
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { analyticsLowStockOp } from '../../packages/repo/src/do/analytics-reads';
import type { SyncSql } from '../../packages/repo/src/do/sync-sql';

const store = 's1';
const db = new DatabaseSync(':memory:');
db.exec(`
  CREATE TABLE products (id TEXT, store_id TEXT, name TEXT, name_ar TEXT, slug TEXT, sku TEXT, status TEXT,
    track_inventory INTEGER, inventory INTEGER, deleted_at INTEGER);
  CREATE TABLE product_variants (product_id TEXT, inventory INTEGER, is_active INTEGER);
  CREATE TABLE product_images (product_id TEXT, url TEXT, position INTEGER);
`);
const add = db.prepare(
  "INSERT INTO products VALUES (?, 's1', ?, NULL, ?, NULL, 'active', 1, 1, ?)"
);
add.run('p1', 'On sale', 'on-sale', null);
add.run('p2', 'Deleted', 'deleted', 1_700_000_000_000);

const sql = {
  all: (q: string, params: unknown[] = []) => db.prepare(q).all(...(params as never[])),
} as unknown as SyncSql;

describe('low stock leaves deleted products out', () => {
  it('a deleted product that kept status active is neither listed nor counted', () => {
    const rows = analyticsLowStockOp(sql, store, { threshold: 10 });
    expect(rows.map(r => r.name)).toEqual(['On sale']);
    expect(rows[0]!.totalMatches).toBe(1);
  });
});
