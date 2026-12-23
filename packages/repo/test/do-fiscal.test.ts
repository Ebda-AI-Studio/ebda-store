// PR R2 (Ruling CF-R2-1): fiscal documents and counters on the StoreDO. The numbering is GAPLESS: the counter bump and the
// document are written in the section of the order, so a section that fails burns no number.
import { describe, expect, it } from 'vitest';
import { openSqlite } from './diff-harness';
import { nodeSyncSql } from './node-sync-sql';
import { ensureMoneyOpsSchema, runMoneyOp } from '../src/do/money-ops';
import {
  cancelSaleDocument,
  issueRefundDocument,
  issueSaleDocument,
  settleFiscalOnReversal,
} from '../src/do/fiscal';
import { MoneyError } from '../src/do/sync-sql';
import { codMarkPaidOp, codReceiptRepairOp, codReceiptStaleCountOp } from '../src/do/job-ops-b';
import { ensurePaymentSchema } from '../src/do/payments';
import { importCodRemittances } from '../src/do/stock-books';
import { changeOrderStatus } from '../src/do/order-status';
import { takeMoneyAlerts } from '../src/do/refundable';

function rig() {
  const raw = openSqlite();
  const db = nodeSyncSql(raw);
  ensureMoneyOpsSchema(db);
  raw.exec(
    `INSERT INTO store_profile (store_id, name, slug, owner_id, address, phone, email) VALUES ('s1', 'Shop', 'shop', 'o1', '1 Nile St', '+201000', 'a@b.c');
     INSERT INTO products (id, store_id, name, name_ar, slug, price, inventory, status) VALUES ('sku', 's1', 'Widget', 'ودجت', 'widget', 1000, 100, 'active');`
  );
  let seq = 0;
  /** an order written by SQL: one item line, VAT-exclusive 14% unless `trn` is set it is a plain receipt. */
  const order = (o: { trn?: string; total?: number; paid?: boolean } = {}) => {
    const id = `o${++seq}`;
    const vat = 140;
    const total = o.total ?? 1140;
    raw
      .prepare(
        `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, tax, tax_included_in_price, tax_rate_bps, taxable_amount, seller_tax_registration_number, seller_tax_legal_name, shipping, discount, cod_fee, total, currency, shipping_address, billing_address)
         VALUES (?, 's1', ?, 'pending', ?, 1000, ?, 0, 1400, 1000, ?, ?, 0, 0, 0, ?, 'EGP', ?, ?)`
      )
      .run(
        id,
        `ORD-${seq}`,
        o.paid ? 'paid' : 'unpaid',
        vat,
        o.trn ?? null,
        o.trn ? 'Shop LLC' : null,
        total,
        JSON.stringify({
          firstName: 'Mona',
          lastName: 'Adel',
          address1: 'Nasr City',
          country: 'Egypt',
        }),
        JSON.stringify({ firstName: 'Mona', lastName: 'Adel' })
      );
    raw
      .prepare(
        `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total) VALUES (?, ?, 'sku', 'Widget', 1, 1000, 1000)`
      )
      .run(`i${seq}`, id);
    return id;
  };
  const issue = (orderId: string) =>
    db.transactionSync(() => issueSaleDocument(db, { storeId: 's1', orderId, now: 1_000 }));
  const docs = () =>
    raw
      .prepare(
        'SELECT doc_type, number, serial, status, total_amount, vat_amount, order_id FROM fiscal_documents ORDER BY doc_type, serial'
      )
      .all() as Array<Record<string, any>>;
  const counter = (t: string) =>
    (
      raw
        .prepare('SELECT last_serial n FROM fiscal_document_counters WHERE doc_type = ?')
        .get(t) as any
    )?.n ?? 0;
  return { raw, db, order, issue, docs, counter };
}

describe('sale documents', () => {
  it('a plain order gets a receipt, a verified seller TRN a tax invoice; the payload names the buyer only on the invoice', () => {
    const r = rig();
    const rcpt = r.issue(r.order());
    const inv = r.issue(r.order({ trn: '123456789' }));
    expect(rcpt).toMatchObject({ docType: 'receipt', number: 'RCT-000001' });
    expect(inv).toMatchObject({ docType: 'tax_invoice', number: 'INV-000001' });
    const payload = (n: string) =>
      JSON.parse(
        (r.raw.prepare('SELECT payload FROM fiscal_documents WHERE number = ?').get(n) as any)
          .payload
      );
    expect(payload('RCT-000001').buyer).toEqual({ name: '', addressAr: [], addressEn: [] });
    expect(payload('INV-000001').buyer).toMatchObject({
      name: 'Mona Adel',
      addressEn: ['Nasr City', 'Egypt'],
    });
    expect(payload('INV-000001').lines[0]).toMatchObject({
      description: 'Widget',
      descriptionAr: 'ودجت',
      amount: 1000,
    });
    expect(payload('INV-000001').seller).toMatchObject({
      name: 'Shop',
      trn: '123456789',
      address: '1 Nile St',
    });
  });

  it('is idempotent per order: the second call returns the first document and burns no number', () => {
    const r = rig();
    const id = r.order();
    const a = r.issue(id);
    expect(r.issue(id)).toEqual(a);
    expect(r.counter('receipt')).toBe(1);
  });

  it('an unbalanced invoice is never issued and the failed section burns no number (gapless)', () => {
    const r = rig();
    r.issue(r.order()); // RCT-000001
    const bad = r.order({ total: 9999 });
    expect(() => r.issue(bad)).toThrowError(MoneyError);
    expect(r.counter('receipt')).toBe(1);
    expect(r.issue(r.order()).number).toBe('RCT-000002');
    expect(r.docs().map(d => d.serial)).toEqual([1, 2]);
  });

  it('a refused createOrder leaves no document and no number', () => {
    const r = rig();
    const err = (() => {
      try {
        runMoneyOp(r.db, 's1', 'createOrder', {
          lines: [{ productId: 'sku', quantity: 1000 }],
          shippingAddress: { name: 'A' },
        });
      } catch (e) {
        return e as MoneyError;
      }
    })();
    expect(err).toBeInstanceOf(MoneyError);
    expect(r.docs()).toEqual([]);
    expect(r.counter('receipt')).toBe(0);
  });

  it('createOrder issues the sale document in its own section, one number per order, in order', () => {
    const r = rig();
    const place = () =>
      runMoneyOp(r.db, 's1', 'createOrder', {
        lines: [{ productId: 'sku', quantity: 1 }],
        shippingAddress: { name: 'A' },
      }) as any;
    const a = place();
    const b = place();
    const rows = r.docs();
    expect(rows.map(d => [d.number, d.order_id])).toEqual([
      ['RCT-000001', a.orderId],
      ['RCT-000002', b.orderId],
    ]);
  });
});

describe('cancel and credit notes', () => {
  it('an order that took no money keeps its number, marked cancelled; a replay is a no-op', () => {
    const r = rig();
    const id = r.order();
    r.issue(id);
    const now = 2_000;
    r.db.transactionSync(() => settleFiscalOnReversal(r.db, { storeId: 's1', orderId: id, now }));
    r.db.transactionSync(() => settleFiscalOnReversal(r.db, { storeId: 's1', orderId: id, now }));
    expect(r.docs()).toMatchObject([{ number: 'RCT-000001', status: 'cancelled' }]);
    expect(cancelSaleDocument(r.db, { storeId: 's1', orderId: id, now })).toBeNull();
  });

  it('a paid order gets one refund receipt (credit note on an invoice) for what is left, keyed per order', () => {
    const r = rig();
    const id = r.order({ trn: '123456789', paid: true });
    r.issue(id);
    // the reversal always runs after the order's own status flip (cancelOrder / refundOrder): a cancelled order
    r.raw.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?").run(id);
    for (let i = 0; i < 2; i++)
      r.db.transactionSync(() =>
        settleFiscalOnReversal(r.db, { storeId: 's1', orderId: id, now: 3_000 })
      );
    expect(r.docs().map(d => [d.doc_type, d.number, d.total_amount, d.vat_amount])).toEqual([
      ['credit_note', 'CRN-000001', 1140, 140],
      ['tax_invoice', 'INV-000001', 1140, 140],
    ]);
  });

  it('partial refunds each get a note keyed on their refund, are capped at what is un-credited, and sum to the invoice', () => {
    const r = rig();
    const id = r.order({ trn: '123456789', paid: true });
    r.issue(id);
    const refund = (ref: string, amount: number | 'remaining') =>
      r.db.transactionSync(() =>
        issueRefundDocument(r.db, {
          storeId: 's1',
          orderId: id,
          refundRef: ref,
          amount,
          now: 4_000,
        })
      );
    expect(refund('refund:a', 500)).toMatchObject({ number: 'CRN-000001' });
    expect(refund('refund:a', 500)).toMatchObject({ number: 'CRN-000001' }); // the same refund never gets two
    expect(refund('refund:b', 'remaining')).toMatchObject({ number: 'CRN-000002' });
    expect(refund('refund:c', 100)).toBeNull(); // nothing left to credit
    const credits = r.docs().filter(d => d.doc_type === 'credit_note');
    expect(credits.reduce((n, d) => n + d.total_amount, 0)).toBe(1140);
    expect(credits.reduce((n, d) => n + d.vat_amount, 0)).toBe(140);
    expect(r.counter('credit_note')).toBe(2);
  });
});

describe('COD-RECEIPT-NUMBER-AT-PAYMENT-1: the receipt number exists only once the cash is in', () => {
  const cod = (r: ReturnType<typeof rig>, orderId: string) =>
    r.raw
      .prepare(
        `INSERT INTO payments (id, order_id, provider, method, status, amount, currency, created_at, updated_at) VALUES (?, ?, 'cod', 'cod', 'cod_pending', 1140, 'EGP', 1, 1)`
      )
      .run(`pay-${orderId}`, orderId);

  it('an unpaid COD order gets NO receipt and burns no serial', () => {
    const r = rig();
    const o = r.order();
    cod(r, o);
    expect(r.issue(o)).toBeNull();
    expect(r.docs()).toHaveLength(0);
    expect(r.counter('receipt')).toBe(0);
  });

  it('marking it paid allocates the next gapless RCT serial (once, idempotent); an unpaid sibling leaves no gap', () => {
    const r = rig();
    const a = r.order();
    const b = r.order();
    cod(r, a);
    cod(r, b);
    expect(r.issue(a)).toBeNull();
    expect(r.issue(b)).toBeNull();
    // b is collected first: it takes RCT-000001, a later takes RCT-000002 (no number was reserved at placement)
    r.db.transactionSync(() => codMarkPaidOp(r.db, 's1', { orderIds: [b] }));
    r.db.transactionSync(() => codMarkPaidOp(r.db, 's1', { orderIds: [a] }));
    r.db.transactionSync(() => codMarkPaidOp(r.db, 's1', { orderIds: [a] })); // replay
    expect(r.docs().map(d => [d.order_id, d.number])).toEqual([
      [b, 'RCT-000001'],
      [a, 'RCT-000002'],
    ]);
  });

  it('placement passes cod: a COD order whose payment row does not exist yet is deferred too', () => {
    const r = rig();
    const o = r.order();
    expect(
      r.db.transactionSync(() =>
        issueSaleDocument(r.db, { storeId: 's1', orderId: o, now: 1, cod: true })
      )
    ).toBeNull();
    expect(r.docs()).toHaveLength(0);
    // a non-COD placement (no flag, no payment row) still issues at once
    expect(r.issue(r.order())).toMatchObject({ number: 'RCT-000001' });
  });

  it('a cancelled unpaid COD order never had a number to cancel', () => {
    const r = rig();
    const o = r.order();
    cod(r, o);
    r.issue(o);
    r.db.transactionSync(() => settleFiscalOnReversal(r.db, { storeId: 's1', orderId: o, now: 5 }));
    expect(r.docs()).toHaveLength(0);
  });

  it('a COD tax invoice (verified VAT seller) still issues at placement: it is a tax document, not proof of payment', () => {
    const r = rig();
    const o = r.order({ trn: '123456789' });
    cod(r, o);
    expect(r.issue(o)).toMatchObject({ docType: 'tax_invoice', number: 'INV-000001' });
  });

  it('a paid order or a non-COD order is unaffected', () => {
    const r = rig();
    const o = r.order({ paid: true });
    cod(r, o);
    expect(r.issue(o)).toMatchObject({ number: 'RCT-000001' });
  });
});

describe('COD-RECEIPT-ATOMIC-1: the cash flip and the receipt are one unit, and a receipt problem never loses the cash', () => {
  const cod = (r: ReturnType<typeof rig>, orderId: string) =>
    r.raw
      .prepare(
        `INSERT INTO payments (id, order_id, provider, method, status, amount, currency, created_at, updated_at) VALUES (?, ?, 'cod', 'cod', 'cod_pending', 1140, 'EGP', 1, 1)`
      )
      .run(`pay-${orderId}`, orderId);
  const paid = (r: ReturnType<typeof rig>, id: string) =>
    (r.raw.prepare('SELECT payment_status p FROM orders WHERE id = ?').get(id) as any).p;
  const collect = (r: ReturnType<typeof rig>, ids: string[]) =>
    r.db.transactionSync(() => codMarkPaidOp(r.db, 's1', { orderIds: ids }));

  it('an older cancelled COD row never takes the flip: the live cod_pending row is the one completed', () => {
    const r = rig();
    const o = r.order();
    r.raw
      .prepare(
        `INSERT INTO payments (id, order_id, provider, method, status, amount, currency, created_at, updated_at) VALUES ('dead', ?, 'cod', 'cod', 'cancelled', 1140, 'EGP', 1, 1)`
      )
      .run(o);
    r.raw
      .prepare(
        `INSERT INTO payments (id, order_id, provider, method, status, amount, currency, created_at, updated_at) VALUES ('live', ?, 'cod', 'cod', 'cod_pending', 1140, 'EGP', 2, 2)`
      )
      .run(o);
    expect(collect(r, [o]).updated.map(u => u.paymentId)).toEqual(['live']);
    const st = (id: string) =>
      (r.raw.prepare('SELECT status s FROM payments WHERE id = ?').get(id) as any).s;
    expect([st('dead'), st('live')]).toEqual(['cancelled', 'completed']);
  });

  it('a COD order that cannot balance is refused at PLACEMENT, so it never reaches collection', () => {
    const r = rig();
    const bad = r.order({ total: 9999 });
    expect(() =>
      r.db.transactionSync(() =>
        issueSaleDocument(r.db, { storeId: 's1', orderId: bad, now: 1, cod: true })
      )
    ).toThrowError(MoneyError);
  });

  it('bulk with one failing order: the others are receipted, the failing one is recorded paid + pending, then a re-run completes it once', () => {
    const r = rig();
    const a = r.order();
    const bad = r.order();
    const c = r.order();
    for (const o of [a, bad, c]) cod(r, o);
    // the order's total drifts after placement (the failure the receipt cannot absorb)
    r.raw.prepare('UPDATE orders SET total = 9999 WHERE id = ?').run(bad);
    const first = collect(r, [a, bad, c]);
    expect(first.updated.map(u => u.orderId)).toEqual([a, bad, c]); // the cash is recorded for ALL three
    expect(first.receipts.map(x => [x.orderId, x.status, x.number])).toEqual([
      [a, 'issued', 'RCT-000001'],
      [bad, 'pending', undefined],
      [c, 'issued', 'RCT-000002'], // no serial burnt by the failure: gapless
    ]);
    expect(paid(r, bad)).toBe('paid');
    expect(r.docs().map(d => d.order_id)).toEqual([a, c]);
    // fixed, and the admin re-submits the same bulk: a, c are not flipped again and not renumbered; bad gets its receipt
    r.raw.prepare('UPDATE orders SET total = 1140 WHERE id = ?').run(bad);
    const again = collect(r, [a, bad, c]);
    expect(again.updated).toHaveLength(0);
    expect(again.receipts.map(x => [x.orderId, x.status, x.number])).toEqual([
      [bad, 'issued', 'RCT-000003'],
    ]);
    expect(collect(r, [a, bad, c]).receipts).toHaveLength(0);
    expect(r.docs().map(d => d.number)).toEqual(['RCT-000001', 'RCT-000002', 'RCT-000003']);
  });

  it('the repair finds exactly the paid COD orders with no receipt; running it twice issues one serial each', () => {
    const r = rig();
    const bad = r.order();
    const ok = r.order();
    cod(r, bad);
    cod(r, ok);
    r.raw.prepare('UPDATE orders SET total = 9999 WHERE id = ?').run(bad);
    collect(r, [bad, ok]);
    // still broken: reported failed, nothing issued, no serial burnt
    expect(codReceiptRepairOp(r.db, 's1', { paidAfterMs: 0 })).toMatchObject({
      repaired: [],
      failed: [{ orderId: bad, status: 'pending' }],
    });
    expect(r.counter('receipt')).toBe(1);
    r.raw.prepare('UPDATE orders SET total = 1140 WHERE id = ?').run(bad);
    const fixed = codReceiptRepairOp(r.db, 's1', { paidAfterMs: 0 });
    expect(fixed.repaired.map(x => [x.orderId, x.number])).toEqual([[bad, 'RCT-000002']]);
    expect(codReceiptRepairOp(r.db, 's1', { paidAfterMs: 0 })).toEqual({
      repaired: [],
      failed: [],
    });
    expect(r.docs()).toHaveLength(2);
  });

  it('double submit: two collections of the same order flip once and issue one receipt', () => {
    const r = rig();
    const o = r.order();
    cod(r, o);
    const one = collect(r, [o]);
    const two = collect(r, [o]);
    expect(one.updated).toHaveLength(1);
    expect(two.updated).toHaveLength(0);
    expect(r.docs().map(d => d.number)).toEqual(['RCT-000001']);
  });

  it('an outer rollback leaves no flip, no document and no burnt serial (no orphan number)', () => {
    const r = rig();
    const o = r.order();
    cod(r, o);
    expect(() =>
      r.db.transactionSync(() => {
        codMarkPaidOp(r.db, 's1', { orderIds: [o] });
        throw new Error('request failed after the section');
      })
    ).toThrow('request failed');
    expect(paid(r, o)).toBe('unpaid');
    expect(r.docs()).toHaveLength(0);
    expect(r.counter('receipt')).toBe(0);
    expect(collect(r, [o]).receipts[0]).toMatchObject({ status: 'issued', number: 'RCT-000001' });
  });

  it('delivered: a failing receipt never aborts the delivery or the cash (M13): it stays pending, no serial burnt, alerted', () => {
    const r = rig();
    const ok = r.order();
    const bad = r.order();
    cod(r, ok);
    cod(r, bad);
    for (const o of [ok, bad])
      r.raw.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?").run(o);
    r.raw.prepare('UPDATE orders SET total = 9999 WHERE id = ?').run(bad);
    const deliver = (id: string) =>
      changeOrderStatus(r.db, { storeId: 's1', orderId: id, status: 'delivered' } as never);
    deliver(ok);
    expect(r.docs().map(d => [d.order_id, d.number])).toEqual([[ok, 'RCT-000001']]);
    takeMoneyAlerts();
    expect(() => deliver(bad)).not.toThrow();
    const row = r.raw
      .prepare('SELECT status s, payment_status p FROM orders WHERE id = ?')
      .get(bad) as any;
    expect(row).toEqual({ s: 'delivered', p: 'paid' }); // the delivery and the cash always commit
    expect(r.docs().map(d => d.order_id)).toEqual([ok]); // no receipt for the unbalanced order
    expect(r.counter('receipt')).toBe(1); // and no serial burnt
    expect(takeMoneyAlerts().map(a => [a.kind, a.orderId])).toEqual([['cod_receipt_pending', bad]]);
  });
});

describe('WORDS-HAND-PAID-1222: the sale document says how a payment recorded by hand was made', () => {
  const methods = (r: ReturnType<typeof rig>) =>
    (
      r.raw
        .prepare('SELECT doc_type t, payload FROM fiscal_documents ORDER BY rowid')
        .all() as any[]
    ).map(d => [d.t, JSON.parse(d.payload).paymentMethod]);

  it.each([
    ['bank_transfer', 'bank_transfer'],
    ['cash', 'cash'],
    ['instapay', 'instapay'],
  ])('%s: the receipt and its refund receipt carry %s', (method, stored) => {
    const r = rig();
    ensurePaymentSchema(r.db);
    const o = r.order();
    r.db.transactionSync(() => codMarkPaidOp(r.db, 's1', { orderIds: [o], method }));
    r.db.transactionSync(() =>
      issueRefundDocument(r.db, { storeId: 's1', orderId: o, refundRef: 'r1', amount: 500, now: 2 })
    );
    expect(methods(r)).toEqual([
      ['receipt', stored],
      ['refund_receipt', stored],
    ]);
  });

  it('cash collected on delivery stays cash on delivery', () => {
    const r = rig();
    const o = r.order();
    r.raw
      .prepare(
        `INSERT INTO payments (id, order_id, provider, method, status, amount, currency, created_at, updated_at) VALUES ('p', ?, 'cod', 'cod', 'cod_pending', 1140, 'EGP', 1, 1)`
      )
      .run(o);
    r.db.transactionSync(() => codMarkPaidOp(r.db, 's1', { orderIds: [o] }));
    expect(methods(r)).toEqual([['receipt', 'cod']]);
  });

  it('a document issued before keeps what it says, also in its refund', () => {
    const r = rig();
    ensurePaymentSchema(r.db);
    const o = r.order();
    r.db.transactionSync(() =>
      codMarkPaidOp(r.db, 's1', { orderIds: [o], method: 'bank_transfer' })
    );
    r.raw
      .prepare(`UPDATE fiscal_documents SET payload = json_set(payload, '$.paymentMethod', 'cod')`)
      .run();
    r.db.transactionSync(() => codMarkPaidOp(r.db, 's1', { orderIds: [o] }));
    r.db.transactionSync(() =>
      issueRefundDocument(r.db, { storeId: 's1', orderId: o, refundRef: 'r1', amount: 500, now: 2 })
    );
    expect(methods(r)).toEqual([
      ['receipt', 'cod'],
      ['refund_receipt', 'cod'],
    ]);
  });
});

describe('COD-RECEIPT-ATOMIC-1: every DO path that turns a COD order paid issues the receipt', () => {
  const codRow = (r: ReturnType<typeof rig>, orderId: string) =>
    r.raw
      .prepare(
        `INSERT INTO payments (id, order_id, provider, method, status, amount, currency, created_at, updated_at) VALUES (?, ?, 'cod', 'cod', 'cod_pending', 1140, 'EGP', 1, 1)`
      )
      .run(`pay-${orderId}`, orderId);
  const op = (r: ReturnType<typeof rig>, name: string, args: Record<string, unknown>) =>
    runMoneyOp(r.db, 's1', name as never, args) as any;

  it('a COD order paid through a gateway payment link gets its receipt in the webhook section (no hourly repair needed)', () => {
    const r = rig();
    ensurePaymentSchema(r.db);
    const o = r.order();
    codRow(r, o);
    op(r, 'paymentCreate', {
      orderId: o,
      provider: 'paymob',
      amount: 1140,
      transactionId: 'tx-link',
    });
    expect(r.docs()).toHaveLength(0);
    const out = op(r, 'paymentWebhook', {
      input: {
        provider: 'paymob',
        eventId: 'evt-link',
        providerRef: 'tx-link',
        kind: 'payment',
        status: 'completed',
        amount: 1140,
        currency: 'EGP',
      },
      confirmed: null,
    });
    // the one alert is the merchant's "paid online, do not collect cash" (LOOK-PAY-CHECK-1222): the order was a cash order
    expect(out.alerts.map((a: { kind: string; orderId: string }) => [a.kind, a.orderId])).toEqual([
      ['paid_online_cash_chosen', o],
    ]);
    expect(r.docs().map(d => [d.order_id, d.number])).toEqual([[o, 'RCT-000001']]);
    // a replayed webhook issues nothing more
    op(r, 'paymentWebhook', {
      input: {
        provider: 'paymob',
        eventId: 'evt-link-2',
        providerRef: 'tx-link',
        kind: 'payment',
        status: 'completed',
        amount: 1140,
        currency: 'EGP',
      },
      confirmed: null,
    });
    expect(r.docs()).toHaveLength(1);
  });

  it('the repair finds a payment-link COD order whose COD row stays cod_pending (dated by the completed gateway payment)', () => {
    const r = rig();
    const o = r.order();
    codRow(r, o);
    r.raw.prepare("UPDATE orders SET payment_status = 'paid' WHERE id = ?").run(o);
    r.raw
      .prepare(
        `INSERT INTO payments (id, order_id, provider, method, status, amount, currency, paid_at, created_at, updated_at) VALUES ('gw', ?, 'paymob', 'card', 'completed', 1140, 'EGP', 5000, 1, 1)`
      )
      .run(o);
    expect(codReceiptRepairOp(r.db, 's1', { paidAfterMs: 0 }).repaired.map(x => x.orderId)).toEqual(
      [o]
    );
  });

  it('a courier statement that pays a COD order issues its receipt in the same section', () => {
    const r = rig();
    const o = r.order();
    codRow(r, o);
    r.raw.prepare("UPDATE orders SET status = 'delivered' WHERE id = ?").run(o);
    r.raw
      .prepare(
        `INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, cod_amount, pickup_address, delivery_address) VALUES ('sh1','s1',?,'bosta','T1','delivered',1140,'{}','{}')`
      )
      .run(o);
    const out = importCodRemittances(r.db, 's1', {
      carrier: 'bosta',
      rows: [
        {
          trackingNumber: 'T1',
          lineRef: 'L1',
          grossAmount: 1140,
          feeAmount: 0,
          netAmount: 1140,
          remittedAt: new Date('2026-10-01T00:00:00Z'),
        },
      ],
    });
    expect(out.settled).toHaveLength(1);
    expect(r.docs().map(d => [d.order_id, d.number])).toEqual([[o, 'RCT-000001']]);
  });

  it('an order refunded while its receipt is pending still gets its sale document, then the refund document', () => {
    const r = rig();
    const o = r.order();
    codRow(r, o);
    r.raw
      .prepare("UPDATE orders SET payment_status = 'refunded', status = 'refunded' WHERE id = ?")
      .run(o);
    r.raw
      .prepare("UPDATE payments SET status = 'completed', paid_at = 5 WHERE order_id = ?")
      .run(o);
    expect(r.docs()).toHaveLength(0);
    const refund = r.db.transactionSync(() =>
      issueRefundDocument(r.db, {
        storeId: 's1',
        orderId: o,
        refundRef: 'ref-1',
        amount: 'remaining',
        now: 9,
      })
    );
    expect(refund).toMatchObject({ docType: 'refund_receipt' });
    expect(r.docs().map(d => d.doc_type)).toEqual(['receipt', 'refund_receipt']);
    expect(r.docs().reduce((n, d) => n + d.serial, 0)).toBe(2);
  });

  it('a receipt that keeps failing is counted once it ages out of the repair window (never a silent state)', () => {
    const r = rig();
    const o = r.order();
    codRow(r, o);
    r.raw.prepare('UPDATE orders SET total = 9999 WHERE id = ?').run(o);
    collectOne(r, o);
    r.raw.prepare('UPDATE payments SET paid_at = 1000 WHERE order_id = ?').run(o);
    expect(codReceiptRepairOp(r.db, 's1', { paidAfterMs: 5000 }).repaired).toHaveLength(0); // out of the window
    expect(codReceiptStaleCountOp(r.db, 's1', { paidBeforeMs: 5000, sinceMs: 0 }).missing).toBe(1);
    expect(codReceiptStaleCountOp(r.db, 's1', { paidBeforeMs: 500, sinceMs: 0 }).missing).toBe(0);
  });
});
function collectOne(r: ReturnType<typeof rig>, id: string) {
  return r.db.transactionSync(() => codMarkPaidOp(r.db, 's1', { orderIds: [id] }));
}

describe('COD-RECEIPT-ATOMIC-1: the receipt names the payment that settled the order; a refund without a document is never silent', () => {
  const codRow = (r: ReturnType<typeof rig>, orderId: string) =>
    r.raw
      .prepare(
        `INSERT INTO payments (id, order_id, provider, method, status, amount, currency, created_at, updated_at) VALUES (?, ?, 'cod', 'cod', 'cod_pending', 1140, 'EGP', 1, 1)`
      )
      .run(`pay-${orderId}`, orderId);
  const method = (r: ReturnType<typeof rig>, orderId: string) =>
    JSON.parse(
      (r.raw.prepare('SELECT payload FROM fiscal_documents WHERE order_id = ?').get(orderId) as any)
        .payload
    ).paymentMethod;

  it('link-paid COD order: the receipt shows the gateway; cash-collected: cod; statement-settled: cod', () => {
    const r = rig();
    ensurePaymentSchema(r.db);
    const link = r.order();
    codRow(r, link);
    runMoneyOp(r.db, 's1', 'paymentCreate' as never, {
      orderId: link,
      provider: 'paymob',
      amount: 1140,
      transactionId: 'tx-m',
    });
    runMoneyOp(r.db, 's1', 'paymentWebhook' as never, {
      input: {
        provider: 'paymob',
        eventId: 'e-m',
        providerRef: 'tx-m',
        kind: 'payment',
        status: 'completed',
        amount: 1140,
        currency: 'EGP',
      },
      confirmed: null,
    });
    expect(method(r, link)).toBe('paymob');
    const cash = r.order();
    codRow(r, cash);
    r.db.transactionSync(() => codMarkPaidOp(r.db, 's1', { orderIds: [cash] }));
    expect(method(r, cash)).toBe('cod');
    const stmt = r.order();
    codRow(r, stmt);
    r.raw.prepare("UPDATE orders SET status = 'delivered' WHERE id = ?").run(stmt);
    r.raw
      .prepare(
        `INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, cod_amount, pickup_address, delivery_address) VALUES ('shm','s1',?,'bosta','TM','delivered',1140,'{}','{}')`
      )
      .run(stmt);
    importCodRemittances(r.db, 's1', {
      carrier: 'bosta',
      rows: [
        {
          trackingNumber: 'TM',
          lineRef: 'LM',
          grossAmount: 1140,
          feeAmount: 0,
          netAmount: 1140,
          remittedAt: new Date('2026-10-01T00:00:00Z'),
        },
      ],
    });
    expect(method(r, stmt)).toBe('cod');
  });

  it('a refund whose pending sale document cannot be issued reports it, and the daily count keeps it (refunded orders included)', () => {
    const r = rig();
    const o = r.order();
    codRow(r, o);
    r.raw
      .prepare('UPDATE orders SET total = 9999, payment_status = ?, status = ? WHERE id = ?')
      .run('refunded', 'refunded', o);
    r.raw
      .prepare("UPDATE payments SET status = 'completed', paid_at = 1000 WHERE order_id = ?")
      .run(o);
    const out = runMoneyOp(r.db, 's1', 'fiscalRefund' as never, {
      orderId: o,
      refundRef: 'ref-x',
      amount: 'remaining',
    }) as any;
    expect(out.document).toBeNull();
    expect(out.refundWithoutDocument).toMatchObject({ orderId: o });
    expect(r.docs()).toHaveLength(0);
    expect(codReceiptStaleCountOp(r.db, 's1', { paidBeforeMs: 5000, sinceMs: 0 }).missing).toBe(1);
  });
});

describe('COD-RECEIPT-ATOMIC-1: mark-paid flips an order whose cash is still due, never a refunded one', () => {
  const codRow = (r: ReturnType<typeof rig>, o: string) =>
    r.raw
      .prepare(
        `INSERT INTO payments (id, order_id, provider, method, status, amount, currency, created_at, updated_at) VALUES (?, ?, 'cod', 'cod', 'cod_pending', 1140, 'EGP', 1, 1)`
      )
      .run(`pay-${o}`, o);
  const pstatus = (r: ReturnType<typeof rig>, o: string) =>
    (r.raw.prepare('SELECT payment_status p FROM orders WHERE id = ?').get(o) as any).p;

  it('a refunded or disputed payment state is never turned back into paid, and gets no receipt', () => {
    const r = rig();
    for (const state of ['refunded', 'disputed']) {
      const o = r.order();
      codRow(r, o);
      r.raw.prepare('UPDATE orders SET payment_status = ? WHERE id = ?').run(state, o);
      const out = r.db.transactionSync(() => codMarkPaidOp(r.db, 's1', { orderIds: [o] }));
      expect(out.updated).toHaveLength(0);
      expect(out.receipts).toHaveLength(0);
      expect(pstatus(r, o)).toBe(state);
    }
    expect(r.docs()).toHaveLength(0);
  });

  /** unpaid COD order -> merchant payment link -> the gateway attempt FAILS: order `failed`, COD row still cod_pending */
  function failedLinkOrder(r: ReturnType<typeof rig>) {
    ensurePaymentSchema(r.db);
    const o = r.order();
    codRow(r, o);
    runMoneyOp(r.db, 's1', 'paymentCreate' as never, {
      orderId: o,
      provider: 'paymob',
      amount: 1140,
      transactionId: `tx-${o}`,
    });
    runMoneyOp(r.db, 's1', 'paymentWebhook' as never, {
      input: {
        provider: 'paymob',
        eventId: `ev-${o}`,
        providerRef: `tx-${o}`,
        kind: 'payment',
        status: 'failed',
        amount: 1140,
        currency: 'EGP',
      },
      confirmed: null,
    });
    expect(pstatus(r, o)).toBe('failed');
    return o;
  }

  it('failed payment-link attempt, then mark-paid: the cash is recorded and the receipt issued (never stuck)', () => {
    const r = rig();
    const o = failedLinkOrder(r);
    const out = r.db.transactionSync(() => codMarkPaidOp(r.db, 's1', { orderIds: [o] }));
    expect(out.updated).toHaveLength(1);
    expect(out.receipts[0]).toMatchObject({ status: 'issued', number: 'RCT-000001' });
    expect(pstatus(r, o)).toBe('paid');
  });

  it('failed payment-link attempt, then delivered: the COD cash is settled and numbered', () => {
    const r = rig();
    const o = failedLinkOrder(r);
    r.raw.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?").run(o);
    changeOrderStatus(r.db, { storeId: 's1', orderId: o, status: 'delivered' } as never);
    expect(pstatus(r, o)).toBe('paid');
    expect(r.docs().map(d => d.order_id)).toEqual([o]);
  });

  it('failed payment-link attempt, then a courier statement: the COD cash is settled and numbered', () => {
    const r = rig();
    const o = failedLinkOrder(r);
    r.raw.prepare("UPDATE orders SET status = 'delivered' WHERE id = ?").run(o);
    r.raw
      .prepare(
        `INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, cod_amount, pickup_address, delivery_address) VALUES ('shf','s1',?,'bosta','TF','delivered',1140,'{}','{}')`
      )
      .run(o);
    const out = importCodRemittances(r.db, 's1', {
      carrier: 'bosta',
      rows: [
        {
          trackingNumber: 'TF',
          lineRef: 'LF',
          grossAmount: 1140,
          feeAmount: 0,
          netAmount: 1140,
          remittedAt: new Date('2026-10-01T00:00:00Z'),
        },
      ],
    });
    expect(out.settled).toHaveLength(1);
    expect(pstatus(r, o)).toBe('paid');
    expect(r.docs().map(d => d.order_id)).toEqual([o]);
  });
});
