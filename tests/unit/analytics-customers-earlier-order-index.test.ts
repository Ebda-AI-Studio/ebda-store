/**
 * First-time and returning buyers ask, for each order of the window, whether the same buyer ordered before it. That question
 * must go through the (store, buyer) index: through the date index it walks every earlier order of the shop each time.
 */
import { describe, expect, it } from 'vitest';
import { insertSqlite, openSqlite } from '../../packages/repo/test/diff-harness';
import { analyticsCustomersOp } from '../../packages/repo/src/do/analytics-reads';

const START = 1_000_000;
const END = 2_000_000;

/** Buyer, status and time of each order. `+` in the query only picks the index: it must not move any of these numbers. */
const ORDERS: Array<[buyer: string | null, status: string, at: number]> = [
  ['back', 'delivered', 10],
  ['back', 'delivered', START + 1],
  ['new', 'delivered', START], // exactly at the start of the window is not "before" it
  ['new', 'pending', START + 2],
  ['dropped', 'cancelled', 20],
  ['dropped', 'refunded', START + 3],
  ['only-cancelled', 'cancelled', START + 4],
  [null, 'delivered', 30],
  [null, 'delivered', START + 5],
  ['later', 'delivered', END + 1],
];

function shop() {
  const db = openSqlite();
  insertSqlite(
    db,
    'Order',
    ORDERS.map(([customerId, status, at], i) => ({
      id: `o-${i}`,
      storeId: 's',
      orderNumber: `N-${i}`,
      customerId,
      status,
      subtotal: 100,
      total: 100,
      shippingAddress: {},
      billingAddress: {},
      createdAt: new Date(at),
      updatedAt: new Date(at),
    }))
  );
  return db;
}

describe('customer counts', () => {
  it('count only the orders the sales count, with or without the index hint', () => {
    const db = shop();
    const run = (rewrite: (sql: string) => string) =>
      analyticsCustomersOp(
        {
          all: (sql: string, params: unknown[]) =>
            db.prepare(rewrite(sql)).all(...(params as never[])) as Record<string, unknown>[],
          run: () => ({ changes: 0 }),
          transactionSync: <T>(fn: () => T) => fn(),
        },
        's',
        { startMs: START, endMs: END, nonRevenue: ['cancelled'] }
      );
    const now = run(sql => sql);
    let dropped = 0;
    const without = run(sql => {
      if (!sql.includes('+e.created_at')) return sql;
      dropped++;
      return sql.replace('+e.created_at', 'e.created_at');
    });
    expect(dropped).toBe(2);
    expect(now).toEqual(without);
    // GROUP-A-1222 q50: a cancelled or refunded order is no sale, so 'dropped' and 'only-cancelled' are not buyers
    expect(now.newCustomers).toBe(1);
    expect(now.returningCustomers).toBe(1);
    // the money list still leaves the cancelled and refunded orders out
    expect(now.top.map(t => t.customerId)).not.toContain('dropped');
    expect(now.top).toContainEqual({ customerId: 'back', total: 200, count: 2 });
  });
});

describe('earlier-order check of the customer counts', () => {
  it('searches by buyer, not by date', () => {
    const db = openSqlite();
    const plans: string[] = [];
    const logged = {
      all: (sql: string, params: unknown[]) => {
        if (sql.includes('FROM orders e')) {
          const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(params as never[]));
          plans.push((plan as Array<{ detail: string }>).map(p => p.detail).join('\n'));
        }
        return db.prepare(sql).all(...(params as never[])) as Record<string, unknown>[];
      },
      run: () => ({ changes: 0 }),
      transactionSync: <T>(fn: () => T) => fn(),
    };
    analyticsCustomersOp(logged, 's', { startMs: 0, endMs: 1, nonRevenue: ['cancelled'] });
    expect(plans).toHaveLength(2);
    for (const plan of plans) {
      expect(plan).toMatch(/SEARCH e\b.*\(store_id=\? AND customer_id=\?\)/);
    }
  });
});
