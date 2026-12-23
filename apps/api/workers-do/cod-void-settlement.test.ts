import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import { classifyPaymentEvent } from '../../../packages/shared/src/payment-event-words';
import type { StoreDO } from '../src/cf/store-do/store-do';

const ns = (env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> }).STORE_DO;
type Reply =
  | { ok: true; json: string }
  | { ok: false; code: string; status: number; message: string; meta?: unknown };
const result = <T>(r: Reply) => {
  if (!r.ok) throw new Error(r.code);
  return decodeRpc<T>(r.json);
};

async function fixture(store: string, paymentStatus: string, orderStatus = 'shipped') {
  const stub = ns.get(ns.idFromName(store));
  const money = (op: string, args: object) =>
    stub.moneyOp(store, op, encodeRpc(args)) as Promise<Reply>;
  const sql = (query: string, ...args: (string | number)[]) =>
    runInDurableObject(stub, (_instance, state) =>
      state.storage.sql.exec(query, ...args).toArray()
    );
  await money('cancel', { orderId: 'nope' });
  await sql(
    `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, shipping_address, billing_address)
     VALUES ('o1', ?, '892', ?, 'unpaid', 5000, 5000, '{}', '{}')`,
    store,
    orderStatus
  );
  await sql(
    `INSERT INTO payments (id, order_id, provider, status, amount) VALUES ('p1', 'o1', 'cod', ?, 5000)`,
    paymentStatus
  );
  await sql(
    `INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, cod_amount, pickup_address, delivery_address)
     VALUES ('s1', ?, 'o1', 'bosta', 'T1', 'delivered', 5000, '{}', '{}')`,
    store
  );
  return {
    sql,
    markPaid: (orderIds = ['o1']) => money('codMarkPaid', { orderIds }),
    cancel: () => money('cancel', { orderId: 'o1' }),
    deliver: (carrierCodAmount?: number) =>
      money('orderStatus', { orderId: 'o1', status: 'delivered', carrierCodAmount }),
    statement: async (gross = 5000) =>
      result<{
        inserted: number;
        settled: unknown[];
        flagged: unknown[];
      }>(
        (await stub.stockOp(
          store,
          'importCodRemittances',
          encodeRpc({
            carrier: 'bosta',
            rows: [
              {
                trackingNumber: 'T1',
                lineRef: 'L1',
                grossAmount: gross,
                feeAmount: 200,
                netAmount: gross - 200,
                remittedAt: new Date('2026-10-01T00:00:00Z'),
              },
            ],
          })
        )) as Reply
      ),
    states: () =>
      sql(`SELECT o.status AS fulfillment, o.payment_status AS paid, p.status AS payment
      FROM orders o JOIN payments p ON p.order_id = o.id`),
  };
}

describe('row 892: voided COD never settles the order', () => {
  it.each(['cancelled', 'expired'])(
    'refuses merchant mark-paid for a sole %s COD row',
    async status => {
      const f = await fixture(`void-892-mark-${status}`, status);
      expect(await f.markPaid()).toMatchObject({
        ok: false,
        status: 409,
        code: 'COD_ORDER_VOIDED',
        meta: {
          messageAr:
            'الدفع عند الاستلام اتقفل على الطلب ده. ابعت «رابط الدفع»، أو ألغي الطلب واعمل طلب جديد.',
          messageEn:
            'Cash on delivery is closed on this order. Send a payment link, or cancel the order and make a new one.',
        },
      });
      expect(await f.states()).toEqual([
        { fulfillment: 'shipped', paid: 'unpaid', payment: status },
      ]);
    }
  );

  it.each([
    ['cancelled', 'This order is cancelled or refunded. Make a new order.'],
    ['delivered', 'Cash on delivery is closed on this order. Send a payment link.'],
  ])('refuses a %s order with words that fit it', async (orderStatus, messageEn) => {
    const f = await fixture(`void-892-words-${orderStatus}`, 'expired', orderStatus);
    expect(await f.markPaid()).toMatchObject({ code: 'COD_ORDER_VOIDED', meta: { messageEn } });
  });

  it('settles the live row in a mixed bulk request and reports the skipped void', async () => {
    const store = 'void-892-bulk';
    const f = await fixture(store, 'expired');
    await f.sql(
      `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, shipping_address, billing_address)
      VALUES ('live', ?, '893', 'shipped', 'unpaid', 5000, 5000, '{}', '{}')`,
      store
    );
    await f.sql(
      `INSERT INTO payments (id, order_id, provider, status, amount) VALUES ('p2', 'live', 'cod', 'cod_pending', 5000)`
    );
    expect(result(await f.markPaid(['o1', 'live']))).toMatchObject({
      voided: ['o1'],
      updated: [{ orderId: 'live' }],
    });
    expect(await f.sql('SELECT id, payment_status FROM orders ORDER BY id')).toEqual([
      { id: 'live', payment_status: 'paid' },
      { id: 'o1', payment_status: 'unpaid' },
    ]);
  });

  it('records cash collected on delivery of a voided order once without settling', async () => {
    const f = await fixture('void-892-delivery', 'expired');
    expect(result(await f.deliver())).toMatchObject({
      status: 'delivered',
      codSettled: null,
      moneyAlerts: [
        {
          kind: 'cod_cash_on_voided_order',
          orderId: 'o1',
          body: expect.stringMatching(/check whether the customer got the goods/i),
        },
      ],
    });
    expect(await f.states()).toEqual([
      { fulfillment: 'delivered', paid: 'unpaid', payment: 'expired' },
    ]);
    expect(result(await f.deliver())).not.toHaveProperty('moneyAlerts');
    const events = await f.sql('SELECT event_type AS eventType, details FROM payment_events');
    expect(events).toHaveLength(1);
    const details = JSON.parse(String(events[0].details));
    expect(details).toMatchObject({ receivedFils: 5000 });
    expect(classifyPaymentEvent({ eventType: String(events[0].eventType), details })).toBe(
      'cod_cash_on_voided_order'
    );
    expect(await f.sql('SELECT id FROM fiscal_documents')).toEqual([]);
  });

  it('records carrier cash against a cancelled order without reopening fulfillment', async () => {
    const f = await fixture('void-892-carrier', 'cancelled', 'cancelled');
    expect(result(await f.deliver(4600))).toMatchObject({
      status: 'cancelled',
      codSettled: null,
      moneyAlerts: [{ kind: 'cod_cash_on_voided_order', context: { receivedFils: 4600 } }],
    });
    expect(await f.states()).toEqual([
      { fulfillment: 'cancelled', paid: 'unpaid', payment: 'cancelled' },
    ]);
  });

  it('records statement cash on the remittance, leaves the order unpaid and flags it once', async () => {
    const f = await fixture('void-892-statement', 'cancelled', 'delivered');
    await f.sql("UPDATE shipments SET status = 'cancelled'");
    expect(await f.statement(4600)).toMatchObject({
      inserted: 1,
      settled: [],
      flagged: [
        expect.objectContaining({
          orderId: 'o1',
          orderNumber: '892',
          orderStatus: 'delivered',
          paymentStatus: 'unpaid',
          reason: 'order_voided',
        }),
      ],
    });
    expect(await f.sql('SELECT gross_amount, fee_amount, net_amount FROM cod_remittances')).toEqual(
      [{ gross_amount: 4600, fee_amount: 200, net_amount: 4400 }]
    );
    expect(await f.states()).toEqual([
      { fulfillment: 'delivered', paid: 'unpaid', payment: 'cancelled' },
    ]);
    expect(await f.statement(4600)).toMatchObject({ inserted: 0, settled: [], flagged: [] });
    expect(await f.sql('SELECT id FROM fiscal_documents')).toEqual([]);
  });

  // a cancel leaves the cash row waiting, so the line must be shown for this reason too
  it('flags statement cash on an ordinarily cancelled order as order_closed', async () => {
    const f = await fixture('void-892-cancelled-closed', 'cod_pending', 'confirmed');
    result(await f.cancel());
    expect(await f.statement(4600)).toMatchObject({
      flagged: [{ orderId: 'o1', orderStatus: 'cancelled', reason: 'order_closed' }],
    });
    expect(await f.states()).toEqual([
      { fulfillment: 'cancelled', paid: 'unpaid', payment: 'cod_pending' },
    ]);
  });

  it('flags statement cash on an order paid another way as paid', async () => {
    const f = await fixture('void-892-paid-twice', 'cancelled', 'delivered');
    await f.sql("UPDATE shipments SET status = 'cancelled'");
    await f.sql("UPDATE orders SET payment_status = 'paid'");
    await f.sql(
      `INSERT INTO payments (id, order_id, provider, status, amount) VALUES ('p2', 'o1', 'paymob', 'completed', 5000)`
    );
    expect(await f.statement(4600)).toMatchObject({
      flagged: [
        { orderId: 'o1', paymentStatus: 'paid', paidOtherwise: true, reason: 'order_voided' },
      ],
    });
  });

  // marked paid by hand, then cancelled, then the statement: one payment, never "give it back"
  it('does not call cash-only payment paid twice', async () => {
    const f = await fixture('void-892-paid-once', 'completed', 'cancelled');
    await f.sql("UPDATE orders SET payment_status = 'paid'");
    expect(await f.statement(4600)).toMatchObject({
      flagged: [{ orderId: 'o1', paymentStatus: 'paid', paidOtherwise: false }],
    });
  });

  it.each(['markPaid', 'deliver', 'statement'] as const)(
    'still settles live COD via %s',
    async path => {
      const f = await fixture(
        `void-892-live-${path}`,
        'cod_pending',
        path === 'statement' ? 'delivered' : 'shipped'
      );
      if (path === 'statement')
        expect(await f.statement()).toMatchObject({
          settled: [{ orderId: 'o1', paymentId: 'p1' }],
          flagged: [],
        });
      else expect((await f[path]()).ok).toBe(true);
      expect(await f.states()).toMatchObject([{ paid: 'paid', payment: 'completed' }]);
    }
  );
});
