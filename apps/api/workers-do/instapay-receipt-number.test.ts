import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// INSTAPAY-RECEIPT-AT-PAYMENT-1 (extends COD-RECEIPT-NUMBER-AT-PAYMENT-1): a sales receipt means money was received, so the RCT-
// number of an InstaPay order is allocated when the merchant CONFIRMS the transfer, in the same section (`confirmPayment`), by the
// same tolerant issue the COD paths use. On real workerd with the real StoreDO: placement issues none; the confirmation issues
// exactly one; a repeat adds nothing; an expired or cancelled order never gets one; an order numbered before the ruling keeps
// its number; expiry racing the confirmation never leaves "paid without a number" or "numbered and cancelled".
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Stub = ReturnType<typeof stubFor>;
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const op = async (stub: Stub, store: string, name: string, args: object) =>
  (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
const sql = <T>(stub: Stub, q: string, ...bind: unknown[]) =>
  runInDurableObject(stub, (_i, s) => s.storage.sql.exec(q, ...bind).toArray() as unknown as T[]);
const run = (stub: Stub, q: string, ...bind: unknown[]) =>
  runInDurableObject(stub, (_i, s) => void s.storage.sql.exec(q, ...bind));

async function seed(store: string) {
  const stub = stubFor(store);
  await op(stub, store, 'cancel', { orderId: 'nope' }); // binds the store
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'owner')`,
      store,
      store
    );
    s.storage.sql.exec(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Widget', 'widget', 1000, 50, 'active')`,
      store
    );
  });
  return stub;
}

/** An InstaPay order placed and put on hold exactly as checkout + `InstapayService.initiate` do. */
async function placed(stub: Stub, store: string) {
  const a = await op(stub, store, 'createOrder', {
    lines: [{ productId: 'p1', quantity: 1 }],
    shippingAddress: { name: 'A' },
    paymentMethod: 'instapay',
  });
  if (!a.ok) throw new Error(`createOrder refused: ${a.code}`);
  const { orderId, total } = decodeRpc<{ orderId: string; total: number }>(a.json);
  // the hold + its pending payment row as `InstapayService.initiate` leaves them (written directly: its entity-index step needs D1)
  await run(
    stub,
    `UPDATE orders SET status = 'awaiting_payment_confirmation', payment_confirmation_expires_at = ? WHERE id = ?`,
    Date.now() + 3_600_000,
    orderId
  );
  await run(
    stub,
    `INSERT INTO payments (id, order_id, provider, status, amount, currency, metadata, created_at, updated_at) VALUES (?, ?, 'instapay', 'pending', ?, 'EGP', '{}', 1, 1)`,
    `pay-${orderId}`,
    orderId,
    total
  );
  return orderId;
}
const confirm = (stub: Stub, store: string, orderId: string, proofSubmitted = false) =>
  op(stub, store, 'confirmPayment', { orderId, proofSubmitted });
const docs = (stub: Stub, orderId: string) =>
  sql<{ number: string; doc_type: string }>(
    stub,
    `SELECT number, doc_type FROM fiscal_documents WHERE order_id = ? ORDER BY serial`,
    orderId
  );
const orderRow = async (stub: Stub, orderId: string) =>
  (
    await sql<{ status: string; payment_status: string }>(
      stub,
      `SELECT status, payment_status FROM orders WHERE id = ?`,
      orderId
    )
  )[0];
const lastSerial = async (stub: Stub) =>
  (
    await sql<{ n: number }>(
      stub,
      `SELECT coalesce(max(last_serial), 0) AS n FROM fiscal_document_counters WHERE doc_type = 'receipt'`
    )
  )[0].n;

describe('InstaPay receipt number at payment (StoreDO)', () => {
  it('placement issues no number; the confirmation issues exactly one; a double confirmation adds nothing', async () => {
    const stub = await seed('ipr-once');
    const id = await placed(stub, 'ipr-once');
    expect(await docs(stub, id), 'awaiting the transfer: no receipt number').toEqual([]);
    expect(await lastSerial(stub)).toBe(0);

    const first = await confirm(stub, 'ipr-once', id);
    expect(first.ok).toBe(true);
    const issued = await docs(stub, id);
    expect(issued).toHaveLength(1);
    expect(issued[0].doc_type).toBe('receipt');
    expect(issued[0].number).toMatch(/^RCT-\d{6}$/);

    // double click / retried request: the order is no longer awaiting, nothing new is issued
    const again = await confirm(stub, 'ipr-once', id);
    expect(again.ok && decodeRpc<{ changed: boolean }>(again.json).changed).toBe(false);
    expect(await docs(stub, id)).toEqual(issued);
    expect(await lastSerial(stub)).toBe(1);
  });

  it('twenty simultaneous confirmations of one order issue one number', async () => {
    const stub = await seed('ipr-many');
    const id = await placed(stub, 'ipr-many');
    await Promise.all(Array.from({ length: 20 }, () => confirm(stub, 'ipr-many', id)));
    expect(await docs(stub, id)).toHaveLength(1);
    expect(await lastSerial(stub)).toBe(1);
  });

  it('numbering stays gapless: an expired order and a cancelled order burn no serial', async () => {
    const stub = await seed('ipr-gap');
    const a = await placed(stub, 'ipr-gap');
    await confirm(stub, 'ipr-gap', a);
    const expired = await placed(stub, 'ipr-gap');
    await run(
      stub,
      `UPDATE orders SET payment_confirmation_expires_at = ? WHERE id = ?`,
      Date.now() - 1000,
      expired
    );
    const gone = await op(stub, 'ipr-gap', 'expireHold', { orderId: expired });
    expect(gone.ok && decodeRpc<string>(gone.json)).toBe('expired');
    const cancelled = await placed(stub, 'ipr-gap');
    expect((await op(stub, 'ipr-gap', 'cancel', { orderId: cancelled })).ok).toBe(true);
    for (const id of [expired, cancelled]) expect(await docs(stub, id), id).toEqual([]);
    // the window is over and nothing was proven: confirming the expired order is refused, still no number
    expect((await confirm(stub, 'ipr-gap', expired)).ok).toBe(false);
    expect(await docs(stub, expired)).toEqual([]);

    const b = await placed(stub, 'ipr-gap');
    await confirm(stub, 'ipr-gap', b);
    expect((await docs(stub, b))[0].number).toBe('RCT-000002');
  });

  it('an order numbered BEFORE the ruling and still awaiting the transfer keeps its number: confirming adds no second one', async () => {
    const stub = await seed('ipr-legacy');
    const id = await placed(stub, 'ipr-legacy');
    // what placement used to do: the number issued at checkout
    await run(
      stub,
      `INSERT INTO fiscal_documents (id, store_id, order_id, doc_type, serial, number, issued_at, currency, net_amount, vat_amount, total_amount, payload, retain_until, created_at)
       VALUES ('legacy-doc', 'ipr-legacy', ?, 'receipt', 41, 'RCT-000041', 1000, 'EGP', 1000, 0, 1000, '{}', 99999999999999, 1000)`,
      id
    );
    const before = await docs(stub, id);
    expect((await confirm(stub, 'ipr-legacy', id)).ok).toBe(true);
    expect((await confirm(stub, 'ipr-legacy', id)).ok).toBe(true);
    expect(await docs(stub, id)).toEqual(before);
    expect(before.map(d => d.number)).toEqual(['RCT-000041']);
    expect((await orderRow(stub, id)).payment_status).toBe('paid');
    // the counter was not touched: nothing was allocated, nothing is renumbered
    expect(await lastSerial(stub)).toBe(0);
  });

  it('expiry racing the confirmation at the same moment: never paid without a number, never numbered and cancelled', async () => {
    const stub = await seed('ipr-race');
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) {
      const id = await placed(stub, 'ipr-race');
      await run(
        stub,
        `UPDATE orders SET payment_confirmation_expires_at = ? WHERE id = ?`,
        Date.now() - 1000,
        id
      );
      ids.push(id);
    }
    await Promise.all(
      ids.flatMap(id => [
        ...Array.from({ length: 3 }, () => op(stub, 'ipr-race', 'expireHold', { orderId: id })),
        ...Array.from({ length: 3 }, () => confirm(stub, 'ipr-race', id, true)),
      ])
    );
    let confirmed = 0;
    for (const id of ids) {
      const o = await orderRow(stub, id);
      const d = await docs(stub, id);
      if (o.status === 'cancelled') expect(d, `${id} cancelled: no number`).toEqual([]);
      else {
        confirmed++;
        expect(o.payment_status, `${id} confirmed`).toBe('paid');
        expect(d, `${id} paid: exactly one number`).toHaveLength(1);
      }
    }
    // gapless across the whole race: the issued numbers are 1..confirmed
    expect(await lastSerial(stub)).toBe(confirmed);
  });

  it('a receipt that cannot be issued never aborts the confirmation; the repair completes it once, and the marker shows it', async () => {
    const stub = await seed('ipr-fail');
    const id = await placed(stub, 'ipr-fail');
    await run(stub, `DELETE FROM store_profile`); // the receipt cannot be issued (no seller)
    expect((await confirm(stub, 'ipr-fail', id)).ok).toBe(true);
    expect((await orderRow(stub, id)).payment_status, 'the money fact is recorded').toBe('paid');
    expect(await docs(stub, id)).toEqual([]);
    const pending = await op(stub, 'ipr-fail', 'codReceiptPending', { orderIds: [id] });
    expect(pending.ok && decodeRpc<{ pending: string[] }>(pending.json).pending).toEqual([id]);

    await run(
      stub,
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES ('ipr-fail', 'Shop', 'ipr-fail', 'owner')`
    );
    const fixed = await op(stub, 'ipr-fail', 'codReceiptRepair', { paidAfterMs: 0 });
    expect(
      fixed.ok && decodeRpc<{ repaired: Array<{ orderId: string }> }>(fixed.json).repaired
    ).toHaveLength(1);
    const again = await op(stub, 'ipr-fail', 'codReceiptRepair', { paidAfterMs: 0 });
    expect(
      again.ok && decodeRpc<{ repaired: unknown[] }>(again.json).repaired,
      'a second repair issues nothing'
    ).toHaveLength(0);
    expect(await docs(stub, id)).toHaveLength(1);
  });

  // The merchant sends a gateway link for an order still awaiting the transfer and the customer pays through it: the order turns
  // paid in the gateway section, so the number is issued there, once, and a later confirmation adds none.
  const payByLink = async (
    stub: Stub,
    store: string,
    orderId: string,
    total: number,
    ref: string
  ) => {
    await op(stub, store, 'paymentCreate', {
      orderId,
      provider: 'paymob',
      amount: total,
      transactionId: ref,
    });
    return op(stub, store, 'paymentWebhook', {
      input: {
        provider: 'paymob',
        eventId: `evt-${ref}`,
        providerRef: ref,
        kind: 'payment',
        status: 'completed',
        amount: total,
        currency: 'EGP',
      },
      confirmed: null,
    });
  };
  const totalOf = async (stub: Stub, orderId: string) =>
    (await sql<{ total: number }>(stub, `SELECT total FROM orders WHERE id = ?`, orderId))[0].total;

  it('an InstaPay order paid through a gateway link gets its number in that same step, once, never a second one', async () => {
    const stub = await seed('ipr-link');
    const id = await placed(stub, 'ipr-link');
    const total = await totalOf(stub, id);
    expect(await docs(stub, id)).toEqual([]);
    expect((await payByLink(stub, 'ipr-link', id, total, 'tx-link')).ok).toBe(true);
    expect((await orderRow(stub, id)).payment_status).toBe('paid');
    const issued = await docs(stub, id);
    expect(issued, 'issued at once, no hourly repair needed').toHaveLength(1);
    expect(issued[0].number).toMatch(/^RCT-\d{6}$/);
    // a replayed webhook and a later merchant confirmation add nothing
    await payByLink(stub, 'ipr-link', id, total, 'tx-link');
    await confirm(stub, 'ipr-link', id);
    expect(await docs(stub, id)).toEqual(issued);
    expect(await lastSerial(stub)).toBe(1);
  });

  it('a number that cannot be issued at the gateway payment never aborts it: it is alerted as an InstaPay receipt, and the repair completes it once', async () => {
    const stub = await seed('ipr-link-fail');
    const id = await placed(stub, 'ipr-link-fail');
    const total = await totalOf(stub, id);
    await run(stub, `DELETE FROM store_profile`);
    const out = await payByLink(stub, 'ipr-link-fail', id, total, 'tx-fail');
    expect(out.ok).toBe(true);
    expect((await orderRow(stub, id)).payment_status, 'the money fact is recorded').toBe('paid');
    expect(await docs(stub, id)).toEqual([]);
    const alerts = out.ok
      ? (decodeRpc<{ alerts?: Array<{ kind: string; body: string }> }>(out.json).alerts ?? [])
      : [];
    expect(alerts.map(a => a.kind)).toEqual(['instapay_receipt_pending']);
    expect(alerts[0].body).toContain('InstaPay');
    expect(alerts[0].body).not.toContain('cash-on-delivery');
    await run(
      stub,
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES ('ipr-link-fail', 'Shop', 'ipr-link-fail', 'owner')`
    );
    await op(stub, 'ipr-link-fail', 'codReceiptRepair', { paidAfterMs: 0 });
    await op(stub, 'ipr-link-fail', 'codReceiptRepair', { paidAfterMs: 0 });
    expect(await docs(stub, id)).toHaveLength(1);
  });
});
