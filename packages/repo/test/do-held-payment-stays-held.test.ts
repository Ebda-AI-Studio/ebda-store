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
  const hook = (
    eventId: string,
    extra: Record<string, unknown>,
    gateway: 'SUCCESS' | 'FAILURE' | 'PENDING' = 'SUCCESS'
  ) =>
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
      confirmed: { kind: 'payment', status: gateway },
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
  // exactly what `applyPolledStatusOnDo` sends for a failed / expired / cancelled gateway answer
  const failedPoll = (status: 'failed' | 'expired' | 'cancelled') =>
    hook(
      `status-poll:tx-1:${status}`,
      { status, amount: null, currency: null, rawPayload: { source: 'admin_refresh' } },
      'FAILURE'
    );
  return {
    o,
    op,
    one,
    hook,
    poll,
    failedPoll,
    orderPay,
    payStatus,
    meta,
    heldEvents,
    eventUsers,
  };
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

// A held payment keeps its recorded paid amount and its hold through ANY answer that is not a capture: a signed per-attempt
// callback that says failed / pending (Paymob and Kashier send one per card attempt), and a status poll on a held row that is
// already `failed`. Before, only a poll on a pending row was guarded; every other answer took the plain write, which wiped
// the recorded short amount and moved the payment (and an unpaid order) to failed.
describe('a held payment stays held through any answer that is not a capture', () => {
  for (const gateway of ['FAILURE', 'PENDING'] as const) {
    it(`a signed ${gateway} callback keeps the amount, the hold and the order unpaid`, () => {
      const r = rig();
      r.hook('kashier:tx-1:SUCCESS', { amount: r.o.total - 1000 });
      expect(r.orderPay()).toBe('unpaid');
      const status = gateway === 'FAILURE' ? 'failed' : 'pending';

      const out = r.hook(`kashier:tx-1:${gateway}`, { status, amount: null }, gateway);

      expect(out.outcome).toBe('held');
      expect(r.orderPay()).toBe('unpaid'); // never moved to failed
      expect(r.payStatus()).toBe('pending');
      expect(r.meta()).toMatchObject({
        amountMismatch: true,
        mismatchReason: 'paid_amount_mismatch',
        paidAmount: r.o.total - 1000,
        paidCurrency: 'EGP',
      });
    });
  }

  it('a held row that is already failed, then polled failed: the recorded amount and the hold stay', () => {
    const r = rig();
    // a declined first attempt failed the payment, then a short capture arrived on it (the hold keeps the row's status)
    r.hook('kashier:tx-1:FAILURE', { status: 'failed', amount: null }, 'FAILURE');
    expect(r.payStatus()).toBe('failed');
    expect(r.hook('kashier:tx-1:SUCCESS', { amount: r.o.total - 1000 }).outcome).toBe('held');

    const out = r.failedPoll('failed');

    expect(out.outcome).toBe('held');
    expect(r.meta()).toMatchObject({
      amountMismatch: true,
      paidAmount: r.o.total - 1000,
      paidCurrency: 'EGP',
    });
    // still settled by a signed message that states the amount due
    expect(r.hook('kashier:tx-1:SUCCESS:2', {}).outcome).toBe('applied');
    expect(r.orderPay()).toBe('paid');
  });

  it('an expired or cancelled poll on a held pending payment keeps it too, and a repeat is a replay', () => {
    for (const status of ['expired', 'cancelled'] as const) {
      const r = rig();
      r.hook('kashier:tx-1:SUCCESS', { amount: r.o.total - 1000 });
      expect(r.failedPoll(status).outcome).toBe('held');
      expect(r.failedPoll(status).outcome).toBe('replayed');
      expect(r.orderPay()).toBe('unpaid');
      expect(r.meta()).toMatchObject({ amountMismatch: true, paidAmount: r.o.total - 1000 });
    }
  });
});

// The hold is per ORDER, not per payment: payment B of an order whose payment A is held for its amount (a second card attempt,
// a new link) that a gateway now reports failed records B as failed but leaves the order alone. Before, the order moved to
// failed and the "payment failed" fan-out ran while A's money was still held.
describe('a held payment holds its whole order', () => {
  it('a failed answer on another payment of the order records that payment and leaves the order unpaid', () => {
    const r = rig();
    r.hook('kashier:tx-1:SUCCESS', { amount: r.o.total - 1000 });
    const { paymentId: second } = r.op('paymentCreate', {
      orderId: r.o.orderId,
      provider: 'kashier',
      amount: r.o.total,
      transactionId: 'tx-2',
    });

    const out = r.op('paymentWebhook', {
      input: {
        provider: 'kashier',
        eventId: 'kashier:tx-2:FAILURE',
        providerRef: 'tx-2',
        kind: 'payment',
        status: 'failed',
        amount: null,
        currency: null,
      },
      confirmed: { kind: 'payment', status: 'FAILURE' },
    });

    expect(r.one('SELECT status s FROM payments WHERE id = ?', second).s).toBe('failed');
    expect(r.orderPay()).toBe('unpaid');
    expect(out.postCommit).not.toContain('payment_failed');
    expect(r.meta()).toMatchObject({ amountMismatch: true, paidAmount: r.o.total - 1000 });
  });

  it('with no hold on the order the same failed answer still fails it (control)', () => {
    const r = rig();
    r.op('paymentCreate', {
      orderId: r.o.orderId,
      provider: 'kashier',
      amount: r.o.total,
      transactionId: 'tx-2',
    });
    const out = r.op('paymentWebhook', {
      input: {
        provider: 'kashier',
        eventId: 'kashier:tx-2:FAILURE',
        providerRef: 'tx-2',
        kind: 'payment',
        status: 'failed',
        amount: null,
        currency: null,
      },
      confirmed: { kind: 'payment', status: 'FAILURE' },
    });
    expect(r.orderPay()).toBe('failed');
    expect(out.postCommit).toContain('payment_failed');
  });
});

// A declined attempt on a held payment raises its OWN kind of alert, so it never shares a throttle bucket (and a title) with a
// real short capture's `amount_mismatch` and swallows it.
describe('the alert for a failed answer on a held payment', () => {
  it('has its own kind', () => {
    const r = rig();
    r.hook('kashier:tx-1:SUCCESS', { amount: r.o.total - 1000 });
    const out = r.hook('kashier:tx-1:FAILURE', { status: 'failed', amount: null }, 'FAILURE');
    expect(out.alerts).toEqual([
      expect.objectContaining({ kind: 'failed_answer_on_held_payment', orderId: r.o.orderId }),
    ]);
  });
});

// The nightly reminder reads every held payment of the store on its own, whatever its order is doing.
describe('heldPaymentList', () => {
  const list = (r: ReturnType<typeof rig>) =>
    r.op('heldPaymentList', {}) as {
      total: number;
      payments: Array<{ paymentId: string; orderId: string; orderNumber: string }>;
    };

  it('names a held payment, and no longer once a message stating the amount due clears it', () => {
    const r = rig();
    expect(list(r)).toEqual({ total: 0, payments: [] });
    r.hook('kashier:tx-1:SUCCESS', { amount: r.o.total - 1000 });
    expect(list(r)).toMatchObject({
      total: 1,
      payments: [expect.objectContaining({ orderId: r.o.orderId })],
    });
    r.hook('kashier:tx-1:SUCCESS:2', {});
    expect(r.orderPay()).toBe('paid');
    expect(list(r)).toEqual({ total: 0, payments: [] });
  });

  it('a hold the sweep released for a full refund at the gateway is no longer named', () => {
    const r = rig();
    r.hook('kashier:tx-1:SUCCESS', { amount: r.o.total - 1000 });
    const p = list(r).payments[0]!;
    r.op('paymentEventRecord', {
      paymentId: p.paymentId,
      orderId: p.orderId,
      eventType: 'reconciliation',
      provider: 'kashier',
      details: { reason: 'held_payment_refunded_released', source: 'auto_cancel_sweep' },
    });
    expect(list(r).total).toBe(0);
  });

  it('a held payment on an order paid by another payment is still named', () => {
    const r = rig();
    r.hook('kashier:tx-1:SUCCESS', { amount: r.o.total - 1000 });
    r.op('paymentCreate', {
      orderId: r.o.orderId,
      provider: 'kashier',
      amount: r.o.total,
      transactionId: 'tx-2',
    });
    r.op('paymentWebhook', {
      input: {
        provider: 'kashier',
        eventId: 'kashier:tx-2:SUCCESS',
        providerRef: 'tx-2',
        kind: 'payment',
        status: 'completed',
        amount: r.o.total,
        currency: 'EGP',
      },
      confirmed: { kind: 'payment', status: 'SUCCESS' },
    });
    expect(r.orderPay()).toBe('paid');
    expect(list(r).total).toBe(1);
  });
});
