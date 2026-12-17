// A payment HELD by a signed webhook (short, over, another currency) must stay held when a later status poll ("Refresh
// payment", the guest's verify, the auto-cancel sweep) states no amount: the poll's `amount` is OUR expected amount, so
// it must never clear the hold. Only a person, or a signed message with a real, matching amount, does.
import { describe, expect, it } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { ensureMoneyOpsSchema, runMoneyOp } from '../src/do/money-ops';
import { ensurePaymentSchema } from '../src/do/payments';

function rig() {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  ensureMoneyOpsSchema(db);
  ensurePaymentSchema(db);
  raw.exec(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status, cost_price) VALUES ('sku', 's1', 'Widget', 'widget', 1000, 20, 'active', 400);`
  );
  const op = (name: string, args: Record<string, unknown>) =>
    runMoneyOp(db, 's1', name, args) as any;
  const one = (sql: string, ...p: unknown[]) => raw.prepare(sql).get(...(p as never[])) as any;
  const o = op('createOrder', {
    lines: [{ productId: 'sku', quantity: 3 }],
    shippingAddress: { phone: '01000000001' },
  });
  const { paymentId } = op('paymentCreate', {
    orderId: o.orderId,
    provider: 'kashier',
    amount: o.total,
    transactionId: 'tx-1',
  });
  const hook = (eventId: string, extra: Record<string, unknown>) =>
    op('paymentWebhook', {
      input: {
        provider: 'kashier',
        eventId,
        providerRef: 'tx-1',
        kind: 'payment',
        status: 'completed',
        amount: o.total,
        currency: 'EGP',
        ...extra,
      },
      confirmed: { kind: 'payment', status: 'SUCCESS' },
    });
  // exactly what `applyPolledStatusOnDo` sends for a gateway answer that states no amount
  const poll = () =>
    hook('status-poll:tx-1:completed', {
      amount: o.total,
      amountUnverified: true,
      currency: 'EGP',
      rawPayload: { source: 'admin_refresh' },
    });
  const orderPay = () => one('SELECT payment_status s FROM orders WHERE id = ?', o.orderId).s;
  const payStatus = () => one('SELECT status s FROM payments WHERE id = ?', paymentId).s;
  const meta = () => JSON.parse(one('SELECT metadata m FROM payments WHERE id = ?', paymentId).m);
  const heldEvents = () =>
    one(
      `SELECT count(*) n FROM payment_events WHERE payment_id = ? AND json_extract(details, '$.reason') = 'held_stays_held'`,
      paymentId
    ).n as number;
  const eventUsers = () =>
    raw
      .prepare(
        `SELECT triggered_by_user_id u FROM payment_events WHERE event_type = ? AND payment_id = ?`
      )
      .all('reconciliation', paymentId)
      .map((e: any) => e.u);
  return { o, hook, poll, orderPay, payStatus, meta, heldEvents, eventUsers };
}

const HELD = [
  ['short', (total: number) => ({ amount: total - 1000 }), 'paid_amount_mismatch'],
  ['over', (total: number) => ({ amount: total + 1000 }), 'paid_amount_mismatch'],
  ['another currency', () => ({ currency: 'USD' }), 'paid_currency_mismatch'],
] as const;

describe('a held payment stays held through a status poll that states no amount', () => {
  for (const [name, extra, reason] of HELD) {
    it(`${name}: the poll leaves the order unpaid, the payment held, and raises an alert`, () => {
      const r = rig();
      const first = r.hook('kashier:tx-1:SUCCESS', extra(r.o.total));
      expect(first.outcome).toBe('held');
      expect(r.orderPay()).toBe('unpaid');

      const out = r.poll();

      expect(out.outcome).toBe('held');
      expect(r.orderPay()).toBe('unpaid'); // never applied as paid in full
      expect(r.payStatus()).not.toBe('completed');
      expect(r.meta()).toMatchObject({ amountMismatch: true, mismatchReason: reason });
      expect(out.alerts).toEqual([expect.objectContaining({ kind: 'amount_mismatch' })]);
    });
  }

  it('a signed message with the real, matching amount clears the hold', () => {
    const r = rig();
    r.hook('kashier:tx-1:SUCCESS', { amount: r.o.total - 1000 });
    r.poll();
    const out = r.hook('kashier:tx-1:SUCCESS:2', {});
    expect(out.outcome).toBe('applied');
    expect(r.orderPay()).toBe('paid');
  });

  it('five polls of a held payment are ONE event and ONE alert', () => {
    const r = rig();
    r.hook('kashier:tx-1:SUCCESS', { amount: r.o.total - 1000 });
    const outs = [1, 2, 3, 4, 5].map(() => r.poll());
    expect(outs.flatMap(x => x.alerts)).toHaveLength(1);
    expect(r.heldEvents()).toBe(1);
    expect(r.orderPay()).toBe('unpaid');
  });

  for (const [name, extra] of HELD) {
    it(`${name}: neither a poll without an amount, nor a message that does not match, clears it`, () => {
      const r = rig();
      r.hook('kashier:tx-1:SUCCESS', extra(r.o.total));
      r.poll();
      // a matching amount in ANOTHER currency, a short and an over message: still held
      expect(r.hook('k:2', { currency: 'USD' }).outcome).toBe('held');
      expect(r.hook('k:3', { amount: r.o.total - 1000 }).outcome).toBe('held');
      expect(r.hook('k:4', { amount: r.o.total + 1000 }).outcome).toBe('held');
      expect(r.hook('k:5', { amount: undefined }).outcome).toBe('held'); // no amount stated at all
      expect(r.orderPay()).toBe('unpaid');
      expect(r.meta()).toMatchObject({ amountMismatch: true });
      // only a message stating the amount due, in the payment's currency, clears it
      expect(r.hook('k:6', {}).outcome).toBe('applied');
      expect(r.orderPay()).toBe('paid');
      expect(r.meta()).toMatchObject({ amountMismatch: false });
    });
  }

  it('poll first, then a short message: the existing status-only warning still fires, and a matching message clears the flag', () => {
    const r = rig();
    expect(r.poll().outcome).toBe('applied'); // no hold yet: as before
    const out = r.hook('kashier:tx-1:SUCCESS', { amount: r.o.total - 1000 });
    expect(out.outcome).toBe('held');
    expect(out.alerts[0].context).toMatchObject({ confirmedByStatusOnly: true });
    r.hook('kashier:tx-1:SUCCESS:2', {});
    expect(r.meta()).toMatchObject({ amountMismatch: false });
  });

  it('a poll with no earlier hold still confirms (the #625 behaviour is unchanged)', () => {
    const r = rig();
    expect(r.poll().outcome).toBe('applied');
    expect(r.orderPay()).toBe('paid');
  });
});

describe('who pressed Refresh', () => {
  it('a short amount found by a staff refresh is filed on the payment event with that staff id', () => {
    const r = rig();
    r.hook('status-poll:tx-1:completed:100:EGP', {
      amount: 100,
      rawPayload: { source: 'admin_refresh' },
      triggeredByUserId: 'staff-9',
    });
    expect(r.eventUsers()).toContain('staff-9');
  });
});
