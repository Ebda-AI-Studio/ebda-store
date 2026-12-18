// The loyalty clawback of a partial return treats an order as "everything back" ONLY from units actually returned (all earlier
// returns plus this one) against the ordered quantity. Stock bookkeeping (`stock_not_taken`: a phone / stock-override order took
// no stock for a line) says nothing about what the customer holds, so it never counts. Review block of #1494.
import { describe, expect, it } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { earnPointsFromPurchase } from '../src/do/loyalty';
import { refundOrder } from '../src/do/refund';

type Line = { id: string; qty: number; total: number; neverTaken?: number };

function fixture(lines: Line[]) {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  const x = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
  const one = (sql: string, ...p: unknown[]) => raw.prepare(sql).get(...(p as never[])) as any;
  x(
    `INSERT INTO store_config (store_id, loyalty_enabled, loyalty_settings) VALUES ('s1', 1, ?)`,
    JSON.stringify({
      pointsPerEgp: 1,
      expirationMonths: 12,
      minRedeemPoints: 1,
      maxRedeemPercent: 100,
    })
  );
  x(`INSERT INTO customers (id, store_id, first_name, last_name) VALUES ('c1', 's1', 'A', 'B')`);
  const subtotal = lines.reduce((n, l) => n + l.total, 0);
  x(
    `INSERT INTO orders (id, store_id, customer_id, order_number, subtotal, total, status, payment_status, shipping_address, billing_address) VALUES ('o1', 's1', 'c1', 'N1', ?, ?, 'delivered', 'paid', '{}', '{}')`,
    subtotal,
    subtotal
  );
  for (const l of lines) {
    x(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p-${l.id}', 's1', 'P', 'p-${l.id}', ?, 0, 'active')`,
      l.total / l.qty
    );
    x(
      `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total) VALUES (?, 'o1', ?, 'P', ?, ?, ?)`,
      l.id,
      `p-${l.id}`,
      l.qty,
      l.total / l.qty,
      l.total
    );
  }
  const short = lines.filter(l => l.neverTaken);
  if (short.length)
    x(
      `INSERT INTO order_events (id, store_id, order_id, from_status, to_status, actor_id, metadata, created_at) VALUES ('ev-nt', 's1', 'o1', NULL, 'stock_not_taken', 'u1', ?, ?)`,
      JSON.stringify({ items: short.map(l => ({ orderItemId: l.id, quantity: l.neverTaken })) }),
      Date.UTC(2026, 0, 1)
    );
  const earned = earnPointsFromPurchase(db, {
    storeId: 's1',
    customerId: 'c1',
    orderId: 'o1',
    featureEnabled: true,
    now: Date.UTC(2026, 0, 1),
  }).pointsEarned;
  const back = (key: string, id: string, quantity: number, amount: number, noRestock = false) =>
    refundOrder(db, {
      storeId: 's1',
      orderId: 'o1',
      refundKey: key,
      lines: [{ orderItemId: id, quantity }],
      amount,
      ...(noRestock ? { skipRestock: new Set([id]) } : {}),
    }).loyalty.earnedReversed;
  const bal = () =>
    one(`SELECT points FROM loyalty_points WHERE customer_id = 'c1'`).points as number;
  return { earned, back, bal };
}

describe('everything-back counts only units actually returned', () => {
  it('line A (900, never took stock, held by the customer) + line B (100): returning only B takes back 100, not 1000', () => {
    const f = fixture([
      { id: 'a', qty: 1, total: 90000, neverTaken: 1 },
      { id: 'b', qty: 1, total: 10000 },
    ]);
    expect(f.earned).toBe(1000);
    expect(f.back('r1', 'b', 1, 10000)).toBe(100);
    expect(f.bal()).toBe(900);
  });

  it('within one line (qty 3, 2 short on stock): returning 1 takes back 1/3, not everything', () => {
    const f = fixture([{ id: 'a', qty: 3, total: 30000, neverTaken: 2 }]);
    expect(f.earned).toBe(300);
    expect(f.back('r1', 'a', 1, 10000)).toBe(100);
    expect(f.bal()).toBe(200);
  });

  it('two partial returns of everything take back every point (with and without a never-taken line)', () => {
    for (const neverTaken of [undefined, 1]) {
      const f = fixture([{ id: 'a', qty: 2, total: 100000, neverTaken }]);
      expect(f.earned).toBe(1000);
      expect(f.back('r1', 'a', 1, 50000)).toBe(500);
      expect(f.back('r2', 'a', 1, 50000)).toBe(500);
      expect(f.bal()).toBe(0);
    }
  });

  it('three returns of one unit each of a qty-3 line end at zero (the last one takes what is left)', () => {
    const f = fixture([{ id: 'a', qty: 3, total: 30000 }]);
    const parts = [
      f.back('r1', 'a', 1, 10000),
      f.back('r2', 'a', 1, 10000),
      f.back('r3', 'a', 1, 10000),
    ];
    expect(parts.reduce((n, v) => n + v, 0)).toBe(300);
    expect(f.bal()).toBe(0);
  });

  it('a return without restock still counts as returned for the next one', () => {
    const f = fixture([{ id: 'a', qty: 2, total: 100000 }]);
    expect(f.back('r1', 'a', 1, 50000, true)).toBe(500);
    expect(f.back('r2', 'a', 1, 50000, true)).toBe(500);
    expect(f.bal()).toBe(0);
  });
});
