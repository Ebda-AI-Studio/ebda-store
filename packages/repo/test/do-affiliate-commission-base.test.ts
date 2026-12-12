// Ruling AFFILIATE-BASE-1 (Ahmad 2026-12-01: "shipping is always separate"): the affiliate commission base is the GOODS the
// shopper paid for after discounts (subtotal - discount), never the order total. The StoreDO op computes it from its own order
// row with the shared helper; the reversal reads the stored amount. The same cases run on real workerd in
// apps/api/workers-do/affiliate-commission-base.test.ts. Amounts are integer piasters.
import { describe, expect, it } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { ensureMoneyOpsSchema, runMoneyOp } from '../src/do/money-ops';
import { affiliateCommissionMinor } from '../../shared/src/affiliate-commission';

interface O {
  subtotal: number;
  discount?: number;
  shipping?: number;
  tax?: number;
  taxIncluded?: boolean;
  codFee?: number;
  extraAmount?: number;
  total: number;
}

function rig() {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  ensureMoneyOpsSchema(db);
  const x = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
  const q = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as any[];
  x(
    `INSERT INTO affiliates (id, store_id, name, email, referral_code, status) VALUES ('af1', 's1', 'Aff', 'a@example.test', 'CODE', 'active')`
  );
  const place = (id: string, o: O) => {
    x(
      `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, discount, shipping, tax, tax_included_in_price, cod_fee, extra_amount, total, shipping_address, billing_address)
       VALUES (?, 's1', ?, 'delivered', 'paid', ?, ?, ?, ?, ?, ?, ?, ?, '{}', '{}')`,
      id,
      `N-${id}`,
      o.subtotal,
      o.discount ?? 0,
      o.shipping ?? 0,
      o.tax ?? 0,
      o.taxIncluded ? 1 : 0,
      o.codFee ?? 0,
      o.extraAmount ?? 0,
      o.total
    );
    x(
      `INSERT INTO affiliate_referrals (id, store_id, affiliate_id, order_id, referral_code, status, cookie_expires_at) VALUES (?, 's1', 'af1', ?, 'CODE', 'converted', 9999999999999)`,
      `rf-${id}`,
      id
    );
    return `rf-${id}`;
  };
  const commission = (id: string, args: Record<string, unknown>) =>
    runMoneyOp(db, 's1', 'affiliateCommission', { referralId: `rf-${id}`, ...args }) as {
      claimed: boolean;
      commissionAmount: number;
    };
  const earned = () => q('SELECT total_earned t, pending_balance p FROM affiliates')[0];
  return { db, q, place, commission, earned };
}

describe('affiliate commission base (AFFILIATE-BASE-1)', () => {
  it('shipping is not commissionable: 320000 goods + 6000 shipping at 10% pays 32000, not 32600', () => {
    const r = rig();
    r.place('o1', { subtotal: 320000, shipping: 6000, total: 326000 });
    expect(r.commission('o1', { rate: 10 })).toEqual({ claimed: true, commissionAmount: 32000 });
    expect(r.earned()).toEqual({ t: 32000, p: 32000 });
    const ev = r.q(`SELECT details FROM affiliate_events WHERE event_type = 'commission_recorded'`);
    expect(JSON.parse(ev[0].details)).toMatchObject({ commissionAmount: 32000, rate: 10 });
  });

  it('the base is AFTER discounts: 100000 goods - 20000 discount + 5000 shipping at 10% pays 8000', () => {
    const r = rig();
    r.place('o1', { subtotal: 100000, discount: 20000, shipping: 5000, total: 85000 });
    expect(r.commission('o1', { rate: 10 }).commissionAmount).toBe(8000); // not 8500 (total), not 10000 (no discount)
  });

  it('tax added on top is excluded; tax-inclusive prices stay as charged', () => {
    const exclusive = rig();
    exclusive.place('o1', { subtotal: 100000, shipping: 5000, tax: 14000, total: 119000 });
    expect(exclusive.commission('o1', { rate: 10 }).commissionAmount).toBe(10000); // not 11900
    const inclusive = rig();
    inclusive.place('o1', {
      subtotal: 114000, // gross: the 14000 VAT is inside the price the shopper paid for the goods
      tax: 14000,
      taxIncluded: true,
      shipping: 5000,
      total: 119000,
    });
    expect(inclusive.commission('o1', { rate: 10 }).commissionAmount).toBe(11400);
  });

  it('a COD fee and a payment link custom fee are not goods; a no-goods order earns nothing', () => {
    const r = rig();
    r.place('o1', { subtotal: 50000, codFee: 3000, shipping: 4000, total: 57000 });
    expect(r.commission('o1', { rate: 10 }).commissionAmount).toBe(5000);
    r.place('o2', { subtotal: 0, extraAmount: 9000, total: 9000 });
    expect(r.commission('o2', { rate: 10 })).toEqual({ claimed: true, commissionAmount: 0 });
  });

  it('integer piasters: a fractional rate rounds once, to a whole piaster', () => {
    const r = rig();
    r.place('o1', { subtotal: 3333, total: 3333 });
    expect(r.commission('o1', { rate: 7.5 }).commissionAmount).toBe(250); // 249.975
    expect(Number.isInteger(r.earned().t)).toBe(true);
  });

  it('the reversal gives back exactly what was credited, once', () => {
    const r = rig();
    r.place('o1', { subtotal: 320000, shipping: 6000, total: 326000 });
    r.commission('o1', { rate: 10 });
    expect(runMoneyOp(r.db, 's1', 'affiliateReverse', { orderId: 'o1' })).toEqual({
      amount: 32000,
    });
    expect(runMoneyOp(r.db, 's1', 'affiliateReverse', { orderId: 'o1' })).toEqual({ amount: null });
    expect(r.earned()).toEqual({ t: 0, p: 0 });
  });

  it('an older Worker that still sends commissionAmount is tolerated: the DO ignores it and computes its own', () => {
    const r = rig();
    r.place('o1', { subtotal: 320000, shipping: 6000, total: 326000 });
    expect(r.commission('o1', { rate: 10, commissionAmount: 32600 })).toEqual({
      claimed: true,
      commissionAmount: 32000,
    });
  });

  it('a missing rate is refused, and a second claim moves nothing', () => {
    const r = rig();
    r.place('o1', { subtotal: 1000, total: 1000 });
    expect(() => r.commission('o1', {})).toThrow();
    expect(r.commission('o1', { rate: 10 }).claimed).toBe(true);
    expect(r.commission('o1', { rate: 10 })).toEqual({ claimed: false, commissionAmount: 0 });
    expect(r.earned().t).toBe(100);
  });

  it('the shared helper is the one definition: base = max(0, subtotal - discount)', () => {
    expect(affiliateCommissionMinor({ subtotal: 1000, discount: 1500 }, 10)).toBe(0); // discount past the goods: no negative
    expect(affiliateCommissionMinor({ subtotal: 1000 }, 10)).toBe(100);
    expect(affiliateCommissionMinor({ subtotal: 1000, discount: 0 }, -5)).toBe(0);
    expect(affiliateCommissionMinor({ subtotal: 1000, discount: 0 }, Number.NaN)).toBe(0);
  });
});
