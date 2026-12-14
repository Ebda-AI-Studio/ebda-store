import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// COD-RECEIPT-PENDING-MARKER-1: the merchant-facing "receipt pending" state is the SAME predicate the repair job selects with.
// `codReceiptPending` (read only) answers per order; it must agree with `codReceiptRepair` before and after the repair, never
// flag a healthy or non-COD order, and never see another store's order.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
type Stub = ReturnType<typeof stubFor>;
const op = async (stub: Stub, store: string, name: string, args: object) =>
  (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
const run = (stub: Stub, q: string) =>
  runInDurableObject(stub, (_i, s) => void s.storage.sql.exec(q));

async function seed(store: string, paymentMethod: 'cod' | 'card' = 'cod') {
  const stub = stubFor(store);
  await op(stub, store, 'cancel', { orderId: 'nope' });
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'owner')`,
      store,
      store
    );
    s.storage.sql.exec(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Widget', 'widget', 1000, 5, 'active')`,
      store
    );
  });
  const first = await op(stub, store, 'createOrder', {
    lines: [{ productId: 'p1', quantity: 1 }],
    shippingAddress: { name: 'A' },
    paymentMethod,
  });
  if (!first.ok) throw new Error('seed order refused');
  const placed = decodeRpc<{ orderId: string; total: number }>(first.json);
  await op(stub, store, 'paymentCreate', {
    orderId: placed.orderId,
    provider: paymentMethod,
    amount: placed.total,
  });
  return { stub, orderId: placed.orderId };
}
const pendingOf = async (stub: Stub, store: string, orderIds: string[]) => {
  const a = await op(stub, store, 'codReceiptPending', { orderIds });
  if (!a.ok) throw new Error(`codReceiptPending refused: ${a.code}`);
  return decodeRpc<{ pending: string[] }>(a.json).pending;
};
const deliver = (stub: Stub, store: string, orderId: string) =>
  op(stub, store, 'orderStatus', { orderId, status: 'delivered' });
const repair = async (stub: Stub, store: string) => {
  const a = await op(stub, store, 'codReceiptRepair', { paidAfterMs: 0 });
  if (!a.ok) throw new Error('repair refused');
  return decodeRpc<{ repaired: Array<{ orderId: string }>; failed: Array<{ orderId: string }> }>(
    a.json
  );
};

describe('StoreDO codReceiptPending: the marker is the repair predicate', () => {
  it('pending exactly when repair selects the order; gone once the repair issues the receipt', async () => {
    const { stub, orderId } = await seed('rp-agree');
    await run(stub, `DELETE FROM store_profile`); // the receipt cannot be issued
    expect((await deliver(stub, 'rp-agree', orderId)).ok).toBe(true);

    const marker = await pendingOf(stub, 'rp-agree', [orderId]);
    const stillFailing = await repair(stub, 'rp-agree');
    expect(marker).toEqual([orderId]);
    expect(stillFailing.failed.map(x => x.orderId)).toEqual(marker); // same set: the repair selects what the marker shows

    await run(
      stub,
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES ('rp-agree', 'Shop', 'rp-agree', 'owner')`
    );
    // before the repair issues it, still pending (the fixed cause alone changes nothing)
    expect(await pendingOf(stub, 'rp-agree', [orderId])).toEqual([orderId]);
    const fixed = await repair(stub, 'rp-agree');
    expect(fixed.repaired.map(x => x.orderId)).toEqual([orderId]);
    expect(await pendingOf(stub, 'rp-agree', [orderId])).toEqual([]);
  });

  it('a healthy delivered COD order is not pending; neither is an unpaid COD order', async () => {
    const { stub, orderId } = await seed('rp-healthy');
    expect(await pendingOf(stub, 'rp-healthy', [orderId])).toEqual([]); // placed, unpaid
    await deliver(stub, 'rp-healthy', orderId);
    expect(await pendingOf(stub, 'rp-healthy', [orderId])).toEqual([]); // delivered, receipt issued
  });

  it('a non-COD order is never pending, even without a sale document', async () => {
    const { stub, orderId } = await seed('rp-card', 'card');
    await run(stub, `UPDATE orders SET payment_status = 'paid'`);
    await run(stub, `UPDATE payments SET status = 'completed', paid_at = 1`);
    expect(await pendingOf(stub, 'rp-card', [orderId])).toEqual([]);
  });

  it('two-store scope: a store never flags (or leaks) another store order', async () => {
    const a = await seed('rp-store-a');
    await run(a.stub, `DELETE FROM store_profile`);
    await deliver(a.stub, 'rp-store-a', a.orderId);
    const b = await seed('rp-store-b');
    await run(b.stub, `DELETE FROM store_profile`);
    await deliver(b.stub, 'rp-store-b', b.orderId);

    // each engine flags only its own order
    expect(await pendingOf(a.stub, 'rp-store-a', [a.orderId])).toEqual([a.orderId]);
    expect(await pendingOf(b.stub, 'rp-store-b', [a.orderId, b.orderId])).toEqual([b.orderId]);
    // a row tagged with a DIFFERENT store id inside the same engine is never flagged for this store (the store_id predicate)
    await run(a.stub, `UPDATE orders SET store_id = 'rp-store-other'`);
    expect(await pendingOf(a.stub, 'rp-store-a', [a.orderId])).toEqual([]);
    // and the engine refuses to answer for a store id that is not its own
    const foreign = await op(a.stub, 'rp-store-other', 'codReceiptPending', {
      orderIds: [a.orderId],
    });
    expect(foreign).toMatchObject({ ok: false, code: 'STORE_MISMATCH' });
  });

  it('refuses a malformed id list instead of guessing', async () => {
    const { stub } = await seed('rp-bad');
    const bad = await op(stub, 'rp-bad', 'codReceiptPending', { orderIds: [''] });
    expect(bad.ok).toBe(false);
    const tooMany = await op(stub, 'rp-bad', 'codReceiptPending', {
      orderIds: Array.from({ length: 91 }, (_, i) => `o${i}`),
    });
    expect(tooMany.ok).toBe(false);
    expect(await pendingOf(stub, 'rp-bad', [])).toEqual([]);
  });
});
