// MONEY-FACT-STORE-1 follow-up (canon M13): the nightly refund-over-charge reconcile, on the real DO schema (node:sqlite).
// Read-only over payments / orders; one event + one do_flags row per NEW or CHANGED overshoot; never edits refunded_amount,
// never touches the ledger, never throws. The same cases run on real workerd in apps/api/workers-do/refund-overcharge-sweep.test.ts.
import { describe, expect, it } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { ensureMoneyOpsSchema, runMoneyOp } from '../src/do/money-ops';
import { ensurePaymentSchema } from '../src/do/payments';
import { refundOverchargeSweepOp } from '../src/do/refund-reconcile';

function rig(opts: { accounting?: boolean } = {}) {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  ensureMoneyOpsSchema(db);
  ensurePaymentSchema(db);
  for (const s of ['s1', 's2'])
    raw.exec(
      `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES ('${s}', ${opts.accounting === false ? 0 : 1})`
    );
  const q = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as any[];
  const x = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
  const order = (
    store: string,
    id: string,
    total: number,
    refunded: number,
    meta?: Record<string, unknown>
  ) => {
    x(
      `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, shipping_address, billing_address) VALUES (?, ?, ?, 'delivered', 'paid', ?, ?, '{}', '{}')`,
      id,
      store,
      `N-${id}`,
      total,
      total
    );
    x(
      `INSERT INTO payments (id, order_id, provider, status, amount, refunded_amount, metadata, created_at, updated_at) VALUES (?, ?, 'paymob', 'completed', ?, ?, ?, ?, ?)`,
      `pay-${id}`,
      id,
      total,
      refunded,
      meta ? JSON.stringify(meta) : null,
      Date.now(),
      Date.now()
    );
  };
  const setRefunded = (id: string, v: number) =>
    x('UPDATE payments SET refunded_amount = ? WHERE order_id = ?', v, id);
  const sweep = (store = 's1') => runMoneyOp(db, store, 'refundOverchargeSweep', {}) as any;
  const events = (store = 's1') =>
    q(
      `SELECT * FROM payment_events WHERE store_id = ? AND event_type = 'refund_over_reconciled' ORDER BY rowid`,
      store
    );
  const flags = () =>
    q(`SELECT name, value FROM do_flags WHERE name LIKE 'refund_over_reported:%'`);
  return { raw, db, q, x, order, setRefunded, sweep, events, flags };
}

describe('refund-over-charge sweep', () => {
  it('a store with no overshoot finds nothing and writes nothing', () => {
    const r = rig();
    r.order('s1', 'o1', 5000, 5000);
    r.order('s1', 'o2', 5000, 2000);
    const out = r.sweep();
    expect(out).toMatchObject({ found: 0, changed: [], unchanged: 0, errors: [], capped: false });
    expect(r.events()).toHaveLength(0);
    expect(r.flags()).toHaveLength(0);
  });

  it('a payment refunded past its charge is recorded once, never edited, and a second run changes nothing', () => {
    const r = rig();
    r.order('s1', 'o1', 5000, 6000);
    const first = r.sweep();
    expect(first.found).toBe(1);
    expect(first.changed).toEqual([
      expect.objectContaining({
        orderId: 'o1',
        level: 'payment',
        overMinor: 1000,
        chargedMinor: 5000,
      }),
    ]);
    expect(r.events()).toHaveLength(1);
    expect(JSON.parse(r.events()[0].details)).toMatchObject({
      overMinor: 1000,
      previousReportedMinor: null,
    });
    expect(r.flags()).toEqual([{ name: 'refund_over_reported:o1', value: 1000 }]);
    // the sweep reads the column, it never "fixes" it
    expect(r.q('SELECT refunded_amount AS a FROM payments WHERE id = ?', 'pay-o1')[0].a).toBe(6000);
    const second = r.sweep();
    expect(second).toMatchObject({ found: 1, unchanged: 1, changed: [] });
    expect(r.events()).toHaveLength(1);
  });

  it('a grown overshoot is reported again, a resolved one clears its memory, a later one pages again', () => {
    const r = rig();
    r.order('s1', 'o1', 5000, 5500);
    expect(r.sweep().changed).toHaveLength(1); // 500
    r.setRefunded('o1', 5900);
    const grown = r.sweep();
    expect(grown.changed).toEqual([expect.objectContaining({ overMinor: 900 })]);
    expect(JSON.parse(r.events()[1].details).previousReportedMinor).toBe(500);
    r.setRefunded('o1', 5000);
    expect(r.sweep()).toMatchObject({ found: 0, changed: [] });
    expect(r.flags()).toHaveLength(0);
    r.setRefunded('o1', 5900);
    expect(r.sweep().changed).toHaveLength(1);
    expect(r.events()).toHaveLength(3);
  });

  it('the excess #1173 clamped out of refunded_amount is still found from metadata.refundExcessMinor', () => {
    const r = rig();
    r.order('s1', 'o1', 5000, 5000, { refundExcessMinor: 700 });
    const out = r.sweep();
    expect(out.changed).toEqual([expect.objectContaining({ level: 'payment', overMinor: 700 })]);
  });

  it('an order refunded past what was paid across channels (card + store credit) is found at order level', () => {
    const r = rig();
    r.order('s1', 'o1', 5000, 3000);
    r.x(
      `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('c1', 's1', 'A', 'B', 'u1')`
    );
    r.x(
      `INSERT INTO customer_wallets (id, store_id, customer_id, balance, created_at, updated_at) VALUES ('w1', 's1', 'c1', 0, ?, ?)`,
      Date.now(),
      Date.now()
    );
    r.x(
      `INSERT INTO wallet_transactions (id, store_id, wallet_id, customer_id, amount, balance_after, type, idempotency_key, order_id, created_at)
       VALUES ('wt1', 's1', 'w1', 'c1', 2500, 2500, 'refund_credit', 'k1', 'o1', ?)`,
      Date.now()
    );
    const out = r.sweep();
    expect(out.changed).toEqual([
      expect.objectContaining({ level: 'order', overMinor: 500, chargedMinor: 5000 }),
    ]);
  });

  it('two stores never mix: a sweep of s1 neither sees nor clears s2', () => {
    const r = rig();
    r.order('s1', 'o1', 5000, 5000);
    r.order('s2', 'x1', 5000, 6500);
    expect(r.sweep('s1')).toMatchObject({ scanned: 1, found: 0, changed: [], errors: [] });
    expect(r.events('s2')).toHaveLength(0);
    const s2 = r.sweep('s2');
    expect(s2.changed).toEqual([expect.objectContaining({ orderId: 'x1', overMinor: 1500 })]);
    // s1 sweeps again: s2's memory survives (otherwise s2 would page again tomorrow)
    r.sweep('s1');
    expect(r.flags()).toEqual([{ name: 'refund_over_reported:x1', value: 1500 }]);
    expect(r.sweep('s2')).toMatchObject({ unchanged: 1, changed: [] });
    expect(r.events('s1')).toHaveLength(0);
  });

  it('accounting off: still found, and the ledger is never touched', () => {
    const r = rig({ accounting: false });
    r.order('s1', 'o1', 5000, 6000);
    const out = r.sweep();
    expect(out.changed).toHaveLength(1);
    expect(r.q('SELECT COUNT(*) AS n FROM journal_entries')[0].n).toBe(0);
  });

  it('a bad order row is reported in errors and the rest of the pass still runs (never throws)', () => {
    const r = rig();
    r.order('s1', 'a-bad', 5000, 5000);
    r.order('s1', 'z-over', 5000, 6000);
    // a read that fails for ONE order only (a corrupt row on the real DO): the sweep must carry on past it
    const failing = {
      ...r.db,
      all: (sql: string, p?: unknown[]) => {
        if (sql.includes('FROM wallet_transactions') && p?.includes('a-bad'))
          throw new Error('corrupt row');
        return r.db.all(sql, p);
      },
    };
    const out = refundOverchargeSweepOp(failing as typeof r.db, 's1');
    expect(out.errors).toHaveLength(1);
    expect(out.errors[0]).toContain('a-bad');
    expect(out.changed).toEqual([expect.objectContaining({ orderId: 'z-over' })]);
  });

  it('the cap resumes from a saved cursor: night 2 reaches an overshoot past the cap, then the pass wraps', () => {
    const r = rig();
    for (const id of ['o1', 'o2', 'o3', 'o4']) r.order('s1', id, 5000, 5000);
    r.order('s1', 'o5', 5000, 6000); // the overshoot sits PAST the first two slices
    const night = () => runMoneyOp(r.db, 's1', 'refundOverchargeSweep', { cap: 2 }) as any;
    const cursor = () =>
      r.q(`SELECT name FROM do_flags WHERE name LIKE 'refund_over_cursor:s1:%'`).map(f => f.name);
    const n1 = night();
    expect(n1).toMatchObject({ scanned: 2, found: 0, capped: true });
    expect(cursor()).toEqual(['refund_over_cursor:s1:o2']);
    const n2 = night();
    expect(n2).toMatchObject({ scanned: 2, found: 0, capped: true });
    expect(cursor()).toEqual(['refund_over_cursor:s1:o4']);
    const n3 = night(); // the tail: o5 is reached on the third night, never starved
    expect(n3).toMatchObject({ scanned: 1, found: 1, capped: false });
    expect(n3.changed).toEqual([expect.objectContaining({ orderId: 'o5', overMinor: 1000 })]);
    expect(cursor()).toEqual([]); // wrapped
    expect(night()).toMatchObject({ scanned: 2, capped: true }); // and the next cycle starts again from the top
    expect(cursor()).toEqual(['refund_over_cursor:s1:o2']);
  });

  it('a capped night never forgets a reported overshoot it did not scan, but forgets a resolved one with proof', () => {
    const r = rig();
    for (const id of ['o1', 'o2', 'o3']) r.order('s1', id, 5000, 5000);
    r.order('s1', 'o4', 5000, 6000); // still over, past the slice
    r.order('s1', 'o5', 5000, 6000); // reported, then resolved, past the slice
    expect(r.sweep().changed).toHaveLength(2);
    r.setRefunded('o5', 5000);
    const out = runMoneyOp(r.db, 's1', 'refundOverchargeSweep', { cap: 1 }) as any;
    expect(out).toMatchObject({ scanned: 1, capped: true, changed: [] });
    // o4 was not scanned and is still over: its flag survives (no re-page). o5 was not scanned but is provably resolved: cleared.
    expect(r.flags().map(f => f.name)).toEqual(['refund_over_reported:o4']);
  });

  it('a payment-level finding sums refunds per payment against each charge', () => {
    const r = rig();
    r.order('s1', 'o1', 5000, 3500); // order total 5000, split over two payments
    r.x(`UPDATE payments SET amount = 3000 WHERE id = 'pay-o1'`); // 3500 refunded on a 3000 charge: 500 over
    r.x(
      `INSERT INTO payments (id, order_id, provider, status, amount, refunded_amount, created_at, updated_at) VALUES ('pay-o1b', 'o1', 'paymob', 'completed', 2000, 1000, ?, ?)`,
      Date.now(),
      Date.now()
    );
    const out = r.sweep();
    expect(out.changed).toEqual([
      expect.objectContaining({
        level: 'payment',
        overMinor: 500,
        chargedMinor: 5000, // 3000 + 2000
        refundedMinor: 4500, // (3000 + 500 over) + 1000
      }),
    ]);
  });
});
