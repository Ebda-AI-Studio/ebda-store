/**
 * Store migration 0021. Each index is checked against the statement the real code sends (prisma-lite, values bound): SQLite
 * silently keeps walking the table when an index does not fit, so the plan is the proof. Rows exist before the migration.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createPrismaLite } from '../../packages/repo/src/prisma-lite/client';
import { insertSqlite, openSqlite } from '../../packages/repo/test/diff-harness';
import { nodeSqlRunner } from '../../packages/repo/test/node-sql';

const sweep = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('../../apps/api/src/lib/jobs/store-db', () => ({
  storeNameOf: async () => 'shop',
  sweepStoresDb: async (
    _event: unknown,
    args: { fetch: (storeId: string, db: unknown) => Promise<unknown[]> }
  ) => args.fetch('s', sweep.db),
}));
vi.mock('../../apps/api/src/lib/inngest/client', () => ({
  inngest: { createFunction: (_config: unknown, handler: unknown) => handler },
}));
vi.mock('../../apps/api/src/lib/inngest/sweep-run-log', () => ({ logSweepRun: vi.fn() }));

const { paymentAbandonmentSweep } =
  await import('../../apps/api/src/lib/inngest/functions/payment-abandonment-sweep');
const { handleOrderStatusFanoutStuckSweep } =
  await import('../../apps/api/src/lib/inngest/functions/order-status-fanout-stuck-sweep');
const { catalogueMaxPrice } = await import('@api/services/product.service');

const root = path.resolve(__dirname, '../../packages/cf-schema');
const META = JSON.parse(fs.readFileSync(`${root}/generated/prisma-meta.json`, 'utf8'));
const migration = fs.readFileSync(`${root}/migrations/store/0021_hot_path_indexes.sql`, 'utf8');

function open() {
  const sqlite = openSqlite();
  sqlite.exec('PRAGMA foreign_keys = OFF');
  const sent: Array<[string, unknown[]]> = [];
  const base = nodeSqlRunner(sqlite);
  const db = createPrismaLite(
    META,
    {
      ...base,
      all: (sql: string, params: unknown[]) => (sent.push([sql, params]), base.all(sql, params)),
      transactionSync: <T>(fn: () => T) => fn(),
    },
    'store-do',
    { unscoped: true }
  );
  const plans = () =>
    sent
      .splice(0)
      .map(([sql, params]) =>
        (
          sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(params as never[])) as Array<{
            detail: string;
          }>
        )
          .map(p => p.detail)
          .join(' | ')
      )
      .join('\n');
  return { sqlite, db, plans };
}

const step = { run: <T>(_id: string, fn: () => Promise<T>) => fn() };

describe('hourly sweeps', () => {
  it('search by their own conditions instead of walking the orders', async () => {
    const { sqlite, db, plans } = open();
    sweep.db = db;
    const run = async () => {
      await (paymentAbandonmentSweep as unknown as (a: unknown) => Promise<unknown>)({ step });
      await handleOrderStatusFanoutStuckSweep(step);
      return plans();
    };
    expect(await run()).not.toMatch(/orders_(sweep|fanout_unfinished|fanout_unclaimed)/);
    sqlite.exec(migration);
    const after = await run();
    expect(after).toContain(
      'orders_sweep_unpaid_idx (store_id=? AND status=? AND payment_status=? AND created_at<?)'
    );
    expect(after).toContain(
      'orders_fanout_unfinished_idx (store_id=? AND status_fanout_claimed_at'
    );
    expect(after).toContain(
      'orders_fanout_unclaimed_idx (store_id=? AND status_fanout_requested_at'
    );
  });
});

describe('price ceiling of the shop list', () => {
  const at = new Date(0);
  const product = (id: string, price: number, more: Record<string, unknown> = {}) => ({
    id,
    storeId: 's',
    name: id,
    slug: id,
    price,
    status: 'active',
    audience: 'public',
    createdAt: at,
    updatedAt: at,
    ...more,
  });
  const variant = (id: string, productId: string, price: number | null) => ({
    id,
    productId,
    title: id,
    sku: id,
    price,
    createdAt: at,
    updatedAt: at,
  });

  it('is the dearest public price, product or variant, hidden ones left out, variants read through the index', async () => {
    const { sqlite, db, plans } = open();
    insertSqlite(sqlite, 'Product', [
      product('cheap', 500),
      product('variants', 100),
      product('draft', 90_000, { status: 'draft' }),
      product('wholesale', 80_000, { audience: 'wholesale_only' }),
      product('deleted', 70_000, { deletedAt: at }),
    ]);
    insertSqlite(sqlite, 'ProductVariant', [
      variant('inherits', 'cheap', null),
      variant('dear', 'variants', 900),
      variant('hidden-dear', 'draft', 95_000),
      variant('b2b-dear', 'wholesale', 85_000),
    ]);
    const reads = db as unknown as Parameters<typeof catalogueMaxPrice>[1];
    expect(await catalogueMaxPrice('s', reads)).toBe(900);
    plans();
    sqlite.exec(migration);
    expect(await catalogueMaxPrice('s', reads)).toBe(900);
    const after = plans();
    expect(after).toContain('product_variants_price_idx');
    // a dear product with no variant wins too
    insertSqlite(sqlite, 'Product', [product('dearest', 1_000)]);
    expect(await catalogueMaxPrice('s', reads)).toBe(1_000);
  });
});
