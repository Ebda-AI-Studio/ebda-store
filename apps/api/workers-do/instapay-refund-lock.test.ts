// @runtime: workers
import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// M11 (register row 1083): the Postgres `instapay-refund-lock` integration test, on workerd. Recording an InstaPay refund
// twice at once (a double click, two staff) must not double-count: the DO's single thread is the order + payment row lock.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const op = async (stub: ReturnType<typeof stubFor>, store: string, name: string, args: object) =>
  (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;

async function seedPaidOrder(store: string, orderId: string, amount: number) {
  const stub = stubFor(store);
  await op(stub, store, 'cancel', { orderId: 'nope' }); // binds the store
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, shipping_address, billing_address)
       VALUES (?, ?, ?, 'confirmed', 'paid', ?, ?, '{}', '{}')`,
      orderId,
      store,
      orderId,
      amount,
      amount
    );
    s.storage.sql.exec(
      `INSERT INTO payments (id, order_id, provider, status, amount, currency, metadata, created_at, updated_at)
       VALUES (?, ?, 'instapay', 'completed', ?, 'EGP', '{}', 1, 1)`,
      `p-${orderId}`,
      orderId,
      amount
    );
  });
  return stub;
}
const refund = (
  stub: ReturnType<typeof stubFor>,
  store: string,
  orderId: string,
  ref: string,
  amountMinor: number
) =>
  op(stub, store, 'instapayRefundRecord', {
    orderId,
    referenceKey: ref,
    amountMinor,
    record: { reference: ref, recipientName: 'Mona A.' },
    actorUserId: 'actor',
  });
const payment = (stub: ReturnType<typeof stubFor>, orderId: string) =>
  runInDurableObject(stub, (_i, s) => {
    const r = s.storage.sql
      .exec(`SELECT status, refunded_amount, metadata FROM payments WHERE order_id = ?`, orderId)
      .one() as { status: string; refunded_amount: number; metadata: string };
    return {
      status: r.status,
      refunded: r.refunded_amount,
      records: (JSON.parse(r.metadata).refunds ?? []).length as number,
    };
  });

describe('InstaPay refund recording on the Durable Object (M-063, P08/P09)', () => {
  it('the same reference submitted 6 times at once is recorded exactly once', async () => {
    const stub = await seedPaidOrder('irl-store-1', 'o1', 5000);
    const res = await Promise.all(
      Array.from({ length: 6 }, () => refund(stub, 'irl-store-1', 'o1', '12345678901', 1000))
    );
    expect(res.every(r => r.ok)).toBe(true);
    const fresh = res.filter(r => r.ok && !decodeRpc<{ duplicate: boolean }>(r.json).duplicate);
    expect(fresh).toHaveLength(1);
    expect(await payment(stub, 'o1')).toEqual({
      status: 'partially_refunded',
      refunded: 1000,
      records: 1,
    });
  });

  it('two DIFFERENT references that together exceed the payment: exactly one wins, never an over-refund', async () => {
    const stub = await seedPaidOrder('irl-store-2', 'o2', 5000);
    const res = await Promise.all([
      refund(stub, 'irl-store-2', 'o2', '22222222201', 3000),
      refund(stub, 'irl-store-2', 'o2', '22222222202', 3000),
    ]);
    expect(res.filter(r => r.ok)).toHaveLength(1);
    expect(res.filter(r => !r.ok).map(r => (r as { code: string }).code)).toEqual([
      'INVALID_REFUND_AMOUNT',
    ]);
    const p = await payment(stub, 'o2');
    expect(p.refunded).toBe(3000);
    expect(p.records).toBe(1);
  });

  it('two different references that fit both land, and neither record is lost from the array', async () => {
    const stub = await seedPaidOrder('irl-store-3', 'o3', 5000);
    const res = await Promise.all([
      refund(stub, 'irl-store-3', 'o3', '33333333301', 1000),
      refund(stub, 'irl-store-3', 'o3', '33333333302', 2000),
    ]);
    expect(res.every(r => r.ok)).toBe(true);
    const p = await payment(stub, 'o3');
    expect(p.refunded).toBe(3000);
    expect(p.records).toBe(2);
  });
});
