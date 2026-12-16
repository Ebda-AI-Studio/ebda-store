// A partial return takes back the share of the points on the base they were earned on (goods after discounts), not on the
// order total (which also carries delivery, the cash fee and VAT). The earn stores its base; an earn without one keeps the old
// denominator. Register row: loyalty earn base (DECISIONS-BATCH2-1216), review block of #1494.
import { describe, expect, it, vi } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { earnPointsFromPurchase, reverseEarnedPointsPartial } from '../src/do/loyalty';

vi.mock('@ebda/database', () => ({
  prisma: {},
  Prisma: {},
  LoyaltyTransactionType: {},
  withMoneyTx: () => undefined,
  withStore: () => undefined,
}));
vi.mock('@ebda/shared', async () => await import('../../shared/src/region'));
vi.mock('../../../apps/api/src/services/alerts.service', () => ({ sendAlert: vi.fn() }));
vi.mock('../../../apps/api/src/middleware/error-handler', () => ({
  AppError: class extends Error {},
}));
vi.mock('../../../apps/api/src/lib/logger', () => ({ default: {} }));
vi.mock('../../../apps/api/src/services/feature.service', () => ({ featureService: {} }));

const F = { featureEnabled: true };

// 1000 of goods (1000 points) + 60 of delivery and fees on the total
function setup(subtotal = 100000, total = 106000, discount = 0) {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  const x = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
  const one = (sql: string, ...p: unknown[]) => raw.prepare(sql).get(...(p as never[])) as any;
  x(
    `INSERT INTO store_config (store_id, loyalty_enabled, loyalty_settings) VALUES ('s1', 1, '{}')`
  );
  x(`INSERT INTO customers (id, store_id, first_name, last_name) VALUES ('c1', 's1', 'A', 'B')`);
  x(
    `INSERT INTO orders (id, store_id, customer_id, order_number, subtotal, discount, total, shipping_address, billing_address) VALUES ('o1', 's1', 'c1', 'N1', ?, ?, ?, '{}', '{}')`,
    subtotal,
    discount,
    total
  );
  earnPointsFromPurchase(db, { storeId: 's1', customerId: 'c1', orderId: 'o1', ...F });
  const back = (
    key: string,
    value: number,
    kind: 'lines' | 'amount',
    extra: { everythingBack?: boolean } = {}
  ) =>
    reverseEarnedPointsPartial(db, {
      storeId: 's1',
      orderId: 'o1',
      refundKey: key,
      value,
      kind,
      ...extra,
    })!.pointsReversed;
  const bal = () => one(`SELECT points, total_earned FROM loyalty_points WHERE customer_id = 'c1'`);
  return { x, one, back, bal };
}

describe('partial return clawback on the earn base', () => {
  it('stores the base the points were earned on with the earn', () => {
    const f = setup();
    expect(
      f.one(`SELECT description FROM loyalty_transactions WHERE type = 'earn_purchase'`).description
    ).toContain('[earn-base:100000]');
  });

  it('returning half of the goods takes back exactly half (500 of 1000, not 471)', () => {
    const f = setup();
    expect(f.back('k1', 50000, 'lines')).toBe(500);
    expect(f.bal().points).toBe(500);
  });

  it('two partial returns of everything take back every point (no 58 left)', () => {
    const f = setup();
    expect(f.back('k1', 50000, 'lines')).toBe(500);
    expect(f.back('k2', 50000, 'lines', { everythingBack: true })).toBe(500);
    expect(f.bal()).toMatchObject({ points: 0, total_earned: 0 });
  });

  it('odd thirds end at zero when the last return finishes the order', () => {
    const f = setup();
    const a = f.back('k1', 33334, 'lines');
    const b = f.back('k2', 33333, 'lines');
    const c = f.back('k3', 33333, 'lines', { everythingBack: true });
    expect(a + b + c).toBe(1000);
    expect(f.bal().points).toBe(0);
  });

  it('an amount-only refund stays proportional to the total (half of the total = half of the points)', () => {
    const f = setup();
    expect(f.back('k1', 53000, 'amount')).toBe(500);
  });

  it('an earn without a stored base (earned on the old base, the total) keeps the old denominator', () => {
    const f = setup();
    f.x(
      `UPDATE loyalty_transactions SET description = 'Points earned from order (1x multiplier)' WHERE type = 'earn_purchase'`
    );
    expect(f.back('k1', 50000, 'lines')).toBe(471); // floor(1000 * 50000 / 106000)
  });

  it('with a discount the share is of the goods: half of the goods = half of the points', () => {
    const f = setup(100000, 96000, 10000); // earn base 90000 = 900 points
    expect(f.back('k1', 50000, 'lines')).toBe(450);
  });

  it('a replayed refund key takes nothing twice', () => {
    const f = setup();
    expect(f.back('k1', 50000, 'lines')).toBe(500);
    expect(f.back('k1', 50000, 'lines')).toBe(0);
  });
});
