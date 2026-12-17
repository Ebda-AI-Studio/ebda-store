import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';

// BOOKS (found by the #1456 review): the refund leg is the account of the REFUND METHOD, not the sale's. A cash refund of a
// card-paid order must take the money out of the cash account and leave the card clearing account alone. Real workerd + real
// StoreDO, uuid store / order ids (the length that broke prod once).
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const STORE = '6e2d1f6b-8c2f-4d63-9b64-1b2c3d4e5f60';
const ORD = '0a7c91d2-aaaa-4aaa-8bbb-000000000010';
const stub = e.STORE_DO.get(e.STORE_DO.idFromName(STORE));
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const op = async (name: string, args: object) =>
  (await stub.moneyOp(STORE, name, encodeRpc(args), undefined)) as Answer;
const val = <T = any>(a: Answer): T => {
  if (!a.ok) throw new Error(`refused ${a.code}`);
  return decodeRpc<T>(a.json);
};
const sql = <T>(q: string, ...a: unknown[]) =>
  runInDurableObject(stub, (_i, s) => s.storage.sql.exec(q, ...a).toArray() as T[]);
const now = Date.now();

describe('refund leg account follows the refund method (workerd + StoreDO)', () => {
  it('a CASH refund of a CARD (kashier) order credits cash 1020, not the card clearing account 1010; a card refund still credits 1010', async () => {
    await stub.seed({
      store: { id: STORE, slug: 'rl', name: 'rl', currency: 'EGP', createdAt: now, updatedAt: now },
      products: [],
    });
    await sql(
      `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled) VALUES (?, 1)`,
      STORE
    );
    await sql(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status, cost_price) VALUES ('p1', ?, 'Tee', 'tee', 5000, 30, 'active', 2000)`,
      STORE
    );
    await sql(
      `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES ('crm-cust', ?, 'A', 'B', 'cust')`,
      STORE
    );
    for (const [c, t] of [
      ['1010', 'asset'],
      ['1020', 'asset'],
      ['1030', 'asset'],
      ['1200', 'asset'],
      ['2100', 'liability'],
      ['2150', 'liability'],
      ['4000', 'revenue'],
      ['4010', 'revenue'],
      ['4090', 'revenue'],
      ['5000', 'expense'],
    ])
      await sql(
        `INSERT INTO accounts (id, store_id, code, name_en, type, is_system) VALUES ('a' || ?, ?, ?, ?, ?, 1)`,
        c,
        STORE,
        c,
        c,
        t
      );
    await sql(
      `INSERT INTO orders (id, store_id, customer_id, order_number, status, payment_status, subtotal, discount, tax, shipping, total, wallet_amount, shipping_address, billing_address, delivered_at, updated_at, created_at)
       VALUES (?, ?, 'cust', 'ORD-10', 'delivered', 'paid', 10000, 0, 0, 0, 10000, 0, '{}', '{}', ?, ?, ?)`,
      ORD,
      STORE,
      now - 1000,
      now - 1000,
      now - 5000
    );
    for (const i of [1, 2])
      await sql(
        `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total, cost_price) VALUES (?, ?, 'p1', 'Tee', 1, 5000, 5000, 2000)`,
        `item-${i}`,
        ORD
      );
    await sql(
      `INSERT INTO payments (id, order_id, provider, status, amount, created_at, updated_at) VALUES ('pay-10', ?, 'kashier', 'completed', 10000, ?, ?)`,
      ORD,
      now,
      now
    );
    expect(val(await op('journalSale', { orderId: ORD })).posted).toBe(true);

    const finish = async (line: string, method: string) => {
      const returnId = val(
        await op('returnCreate', {
          orderId: ORD,
          customerId: 'cust',
          type: 'return',
          reason: 'wrong size',
          items: [{ orderItemId: line, productId: 'p1', productName: 'Tee', quantity: 1 }],
        })
      ).returnId as string;
      val(await op('returnStatus', { returnId, status: 'approved', userId: 'u1' }));
      val(await op('returnStatus', { returnId, status: 'received', userId: 'u1' }));
      val(await op('returnClaim', { returnId, refundMethod: 'cash' }));
      val(await op('returnFinish', { returnId, refundMethod: 'cash', userId: 'u1' }));
      await sql(`UPDATE returns SET refund_method = ? WHERE id = ?`, method, returnId);
      return returnId;
    };
    const creditedBy = async (returnId: string) =>
      (
        await sql<{ code: string }>(
          `SELECT a.code AS code FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN accounts a ON a.id = l.account_id
            WHERE e.source_id = ? AND l.credit > 0`,
          `${ORD}:partial:${returnId}`
        )
      ).map(r => r.code);

    const cash = await finish('item-1', 'cash');
    val(
      await op('journalPartialReturn', {
        orderId: ORD,
        refundKey: cash,
        items: [{ orderItemId: 'item-1', quantity: 1 }],
      })
    );
    expect(await creditedBy(cash)).toEqual(['1020']);

    const card = await finish('item-2', 'original');
    val(
      await op('journalPartialReturn', {
        orderId: ORD,
        refundKey: card,
        items: [{ orderItemId: 'item-2', quantity: 1 }],
      })
    );
    expect(await creditedBy(card)).toEqual(['1010']);

    const net = await sql<{ code: string; n: number }>(
      `SELECT a.code AS code, SUM(l.debit) - SUM(l.credit) AS n FROM journal_lines l JOIN accounts a ON a.id = l.account_id GROUP BY a.code`
    );
    const by = Object.fromEntries(net.map(r => [r.code, Number(r.n)]));
    expect(by['1020']).toBe(-5000); // the cash handed over left the cash account
    expect(by['1010']).toBe(10000 - 5000); // the card clearing account is down by the CARD refund only
  });
});
