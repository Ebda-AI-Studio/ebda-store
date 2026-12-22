// The merchant cannot confirm an InstaPay order once its window ran out and the shopper sent no proof, even before the hourly
// sweep has cancelled it (real StoreDO on workerd, the `confirmPayment` section `InstapayService.confirm` calls).
import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
type Row = Record<string, any>;

describe('InstaPay confirmation window (StoreDO)', () => {
  it('confirming after the window ran out is refused and books nothing; inside the window it confirms', async () => {
    const store = 'ipw-late';
    const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
    const op = async (name: string, args: object) =>
      (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
    const q = (sql: string, ...p: unknown[]) =>
      runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Row[]);
    await op('cancel', { orderId: 'nope' }); // binds the store
    await q(
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', 'owner')`,
      store
    );
    await q(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Widget', 'widget', 1000, 5, 'active')`,
      store
    );
    const placed = await op('createOrder', {
      lines: [{ productId: 'p1', quantity: 1 }],
      shippingAddress: { name: 'A' },
      paymentMethod: 'instapay',
    });
    if (!placed.ok) throw new Error(`createOrder refused: ${placed.code}`);
    const { orderId, total } = decodeRpc<{ orderId: string; total: number }>(placed.json);
    // the hold and its pending payment as `InstapayService.initiate` leaves them, the window already over (written directly:
    // the initiate step's entity-index write needs D1)
    await q(
      `UPDATE orders SET status = 'awaiting_payment_confirmation', payment_confirmation_expires_at = ? WHERE id = ?`,
      Date.now() - 1000,
      orderId
    );
    await q(
      `INSERT INTO payments (id, order_id, provider, status, amount, currency, metadata, created_at, updated_at) VALUES ('pay', ?, 'instapay', 'pending', ?, 'EGP', '{}', 1, 1)`,
      orderId,
      total
    );
    const state = async () => ({
      order: (await q('SELECT status, payment_status FROM orders WHERE id = ?', orderId))[0],
      payment: (await q(`SELECT status, paid_at FROM payments WHERE id = 'pay'`))[0],
      documents: (await q('SELECT COUNT(*) AS n FROM fiscal_documents'))[0].n,
    });

    expect(await op('confirmPayment', { orderId, proofSubmitted: false })).toMatchObject({
      ok: false,
      code: 'INSTAPAY_CONFIRMATION_EXPIRED',
      status: 409,
    });
    expect(await state()).toEqual({
      order: { status: 'awaiting_payment_confirmation', payment_status: 'unpaid' },
      payment: { status: 'pending', paid_at: null },
      documents: 0,
    });

    // the window alone was the reason: the same order with time left confirms
    await q(
      'UPDATE orders SET payment_confirmation_expires_at = ? WHERE id = ?',
      Date.now() + 3_600_000,
      orderId
    );
    expect((await op('confirmPayment', { orderId, proofSubmitted: false })).ok).toBe(true);
    expect((await state()).order).toEqual({ status: 'confirmed', payment_status: 'paid' });
  });
});
