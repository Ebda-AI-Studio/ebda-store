import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// M13 (never abort a write on an external money fact): marking a COD order delivered always commits the delivery and the cash
// fact. A receipt that cannot be issued is recorded as pending (paid COD order, no sale document), alerted, and repaired later.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
type Stub = ReturnType<typeof stubFor>;
const op = async (stub: Stub, store: string, name: string, args: object, key?: string) =>
  (await stub.moneyOp(store, name, encodeRpc(args), key)) as Answer;
const sql = <T = Record<string, unknown>>(stub: Stub, q: string) =>
  runInDurableObject(stub, (_i, s) => s.storage.sql.exec(q).toArray() as T[]);
const run = (stub: Stub, q: string) =>
  runInDurableObject(stub, (_i, s) => void s.storage.sql.exec(q));

async function codOrder(store: string) {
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
    paymentMethod: 'cod',
  });
  if (!first.ok) throw new Error('seed order refused');
  const placed = decodeRpc<{ orderId: string; total: number }>(first.json);
  await op(stub, store, 'paymentCreate', {
    orderId: placed.orderId,
    provider: 'cod',
    amount: placed.total,
  });
  return { stub, orderId: placed.orderId };
}

const state = (stub: Stub) =>
  sql<{ status: string; payment_status: string }>(
    stub,
    `SELECT status, payment_status FROM orders`
  ).then(r => r[0]);
const docs = (stub: Stub) =>
  sql<{ n: number }>(
    stub,
    `SELECT count(*) AS n FROM fiscal_documents WHERE doc_type = 'receipt'`
  ).then(r => r[0]!.n);
const deliver = async (stub: Stub, store: string, orderId: string, key?: string) => {
  const a = await op(stub, store, 'orderStatus', { orderId, status: 'delivered' }, key);
  if (!a.ok) return { a, out: null };
  return {
    a,
    out: decodeRpc<{
      codSettled: string | null;
      moneyAlerts?: Array<{ kind: string; orderId: string }>;
    }>(a.json),
  };
};
const repair = async (stub: Stub, store: string) => {
  const a = await op(stub, store, 'codReceiptRepair', { paidAfterMs: 0 });
  if (!a.ok) throw new Error('repair refused');
  return decodeRpc<{ repaired: unknown[]; failed: unknown[] }>(a.json);
};

describe('StoreDO.moneyOp orderStatus delivered: the receipt never blocks it', () => {
  it('healthy: delivered, paid, one receipt, no alert', async () => {
    const { stub, orderId } = await codOrder('md-ok');
    const { a, out } = await deliver(stub, 'md-ok', orderId);
    expect(a.ok).toBe(true);
    expect(await state(stub)).toEqual({ status: 'delivered', payment_status: 'paid' });
    expect(await docs(stub)).toBe(1);
    expect(out?.moneyAlerts).toBeUndefined();
  });

  it('store profile missing: still delivered + paid, no receipt, alert raised', async () => {
    const { stub, orderId } = await codOrder('md-noprofile');
    await run(stub, `DELETE FROM store_profile`);
    const { a, out } = await deliver(stub, 'md-noprofile', orderId);
    expect(a.ok).toBe(true);
    expect(await state(stub)).toEqual({ status: 'delivered', payment_status: 'paid' });
    expect(
      await sql(stub, `SELECT 1 FROM payments WHERE provider = 'cod' AND status = 'completed'`)
    ).toHaveLength(1);
    expect(await docs(stub)).toBe(0);
    expect(out?.moneyAlerts?.map(x => x.kind)).toEqual(['cod_receipt_pending']);
  });

  it('total does not match its lines: still delivered + paid, no receipt, alert raised', async () => {
    const { stub, orderId } = await codOrder('md-unbalanced');
    await run(stub, `UPDATE orders SET total = total + 7`);
    const { a, out } = await deliver(stub, 'md-unbalanced', orderId);
    expect(a.ok).toBe(true);
    expect(await state(stub)).toEqual({ status: 'delivered', payment_status: 'paid' });
    expect(await docs(stub)).toBe(0);
    expect(out?.moneyAlerts?.map(x => x.kind)).toEqual(['cod_receipt_pending']);
  });

  it('repair issues the receipt once the cause is fixed, exactly once, and burns no serial before', async () => {
    const { stub, orderId } = await codOrder('md-repair');
    await run(stub, `DELETE FROM store_profile`);
    await deliver(stub, 'md-repair', orderId);
    expect((await repair(stub, 'md-repair')).failed).toHaveLength(1); // cause still there: stays pending
    expect(await docs(stub)).toBe(0);
    await run(
      stub,
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES ('md-repair', 'Shop', 'md-repair', 'owner')`
    );
    const first = await repair(stub, 'md-repair');
    expect(first.repaired).toHaveLength(1);
    const second = await repair(stub, 'md-repair');
    expect(second.repaired).toHaveLength(0);
    expect(await docs(stub)).toBe(1);
    expect(
      (
        await sql<{ serial: number }>(
          stub,
          `SELECT serial FROM fiscal_documents WHERE doc_type = 'receipt'`
        )
      ).map(r => r.serial)
    ).toEqual([1]);
  });
});
