import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// Ruling AFFILIATE-BASE-1 (Ahmad 2026-12-01: "shipping is always separate"): the commission base is the goods after discounts
// (subtotal - discount), never the order total. The StoreDO op computes it from its own order row, on REAL workerd (StoreDO
// SQLite). The same cases run on node:sqlite in packages/repo/test/do-affiliate-commission-base.test.ts.
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Stub = ReturnType<typeof stubFor>;
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const money = async <T>(stub: Stub, store: string, name: string, args: object): Promise<T> => {
  const a = (await stub.moneyOp(store, name as never, encodeRpc(args))) as Answer;
  if (!a.ok) throw new Error(`op failed: ${a.code}`);
  return decodeRpc<T>(a.json);
};
const sql = <T = Record<string, unknown>>(stub: Stub, text: string, ...p: unknown[]) =>
  runInDurableObject(stub, (_i, s) => s.storage.sql.exec(text, ...p).toArray() as unknown as T[]);

async function seed(
  store: string,
  o: { subtotal: number; discount?: number; shipping?: number; total: number }
) {
  const stub = stubFor(store);
  await stub.stockOp(store, 'setProduct', encodeRpc({ productId: 'nope', quantity: 0 })); // binds the store
  await sql(
    stub,
    `INSERT INTO affiliates (id, store_id, name, email, referral_code, status) VALUES ('af1', ?, 'Aff', 'a@example.test', 'CODE', 'active')`,
    store
  );
  await sql(
    stub,
    `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, discount, shipping, total, shipping_address, billing_address)
     VALUES ('o1', ?, 'N-o1', 'delivered', 'paid', ?, ?, ?, ?, '{}', '{}')`,
    store,
    o.subtotal,
    o.discount ?? 0,
    o.shipping ?? 0,
    o.total
  );
  await sql(
    stub,
    `INSERT INTO affiliate_referrals (id, store_id, affiliate_id, order_id, referral_code, status, cookie_expires_at) VALUES ('rf1', ?, 'af1', 'o1', 'CODE', 'converted', 9999999999999)`,
    store
  );
  return stub;
}
const earned = async (stub: Stub) =>
  (
    await sql<{ t: number; p: number }>(
      stub,
      'SELECT total_earned t, pending_balance p FROM affiliates'
    )
  )[0];

describe('affiliate commission base on workerd (AFFILIATE-BASE-1)', () => {
  it('shipping is not commissionable: 320000 goods + 6000 shipping at 10% pays 32000, not 32600', async () => {
    const stub = await seed('ab-ship', { subtotal: 320000, shipping: 6000, total: 326000 });
    expect(
      await money(stub, 'ab-ship', 'affiliateCommission', { referralId: 'rf1', rate: 10 })
    ).toEqual({ claimed: true, commissionAmount: 32000 });
    expect(await earned(stub)).toEqual({ t: 32000, p: 32000 });
    expect(await money(stub, 'ab-ship', 'affiliateReverse', { orderId: 'o1' })).toEqual({
      amount: 32000,
    }); // the reversal is on the same base
    expect(await earned(stub)).toEqual({ t: 0, p: 0 });
  });

  it('the base is AFTER discounts: 100000 goods - 20000 discount + 5000 shipping at 10% pays 8000', async () => {
    const stub = await seed('ab-disc', {
      subtotal: 100000,
      discount: 20000,
      shipping: 5000,
      total: 85000,
    });
    expect(
      (
        await money<{ commissionAmount: number }>(stub, 'ab-disc', 'affiliateCommission', {
          referralId: 'rf1',
          rate: 10,
        })
      ).commissionAmount
    ).toBe(8000);
  });

  it('an older Worker that still sends commissionAmount is tolerated: the DO ignores it and computes its own', async () => {
    const stub = await seed('ab-old', { subtotal: 320000, shipping: 6000, total: 326000 });
    expect(
      await money(stub, 'ab-old', 'affiliateCommission', {
        referralId: 'rf1',
        rate: 10,
        commissionAmount: 32600,
      })
    ).toEqual({ claimed: true, commissionAmount: 32000 });
  });
});
