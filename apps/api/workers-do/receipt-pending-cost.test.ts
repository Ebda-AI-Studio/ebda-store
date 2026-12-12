// What the "paid, no receipt yet" reads cost on a store with 50,000 paid orders, in ROWS READ (the engine's own counter), never in
// seconds. The merchant's list runs when the orders page is opened and the repair runs every hour; both hold the store's one
// Durable Object while they read, so they must grow with the orders, never with orders x payments.
import { beforeAll, describe, expect, it } from 'vitest';
import { applyD1Migrations, env, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, doSyncSql, encodeRpc } from '@ebda-src/repo';
import {
  codReceiptPendingListOp,
  codReceiptPendingOp,
  codReceiptRepairOp,
  codReceiptStaleCountOp,
} from '../../../packages/repo/src/do/job-ops-b';
import type { SyncSql } from '../../../packages/repo/src/do/sync-sql';
import type { StoreDO } from '../src/cf/store-do/store-do';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const STORE = 'receipt-cost';
const stub = () => e.STORE_DO.get(e.STORE_DO.idFromName(STORE));
const ORDERS = 50_000;
const MINUTE = 60_000;
const DAY = 86_400_000;
/** order i was paid i minutes before this moment, so the 50,000 reach 34 days back: past the 30 day window */
const PAID = Date.now();
const WINDOW = PAID - 30 * DAY;

const q = (sql: string, ...p: unknown[]) =>
  runInDurableObject(
    stub(),
    (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Array<Record<string, unknown>>
  );
async function op<T>(name: string, args: object): Promise<T> {
  const a = (await stub().moneyOp(STORE, name, encodeRpc(args))) as
    | { ok: true; json: string }
    | { ok: false; code: string };
  if (!a.ok) throw new Error(`${name} refused ${a.code}`);
  return decodeRpc<T>(a.json);
}

/** Runs `f` on the store's engine and returns its answer with the rows each statement read; every write is rolled back. */
const measured = <T>(f: (db: SyncSql) => T) =>
  runInDurableObject(stub(), (_i, s) => {
    const reads: number[] = [];
    const real = doSyncSql(s.storage);
    const db: SyncSql = {
      ...real,
      all: (sql, params) => {
        const c = s.storage.sql.exec(sql, ...(params as SqlStorageValue[]));
        const rows = c.toArray();
        reads.push(c.rowsRead);
        return rows;
      },
    };
    let answer: T | undefined;
    const undo = new Error('undo');
    try {
      s.storage.transactionSync(() => {
        answer = f(db);
        throw undo;
      });
    } catch (err) {
      if (err !== undo) throw err;
    }
    return { answer: answer as T, reads, total: reads.reduce((n, r) => n + r, 0) };
  });

let template = '';
/** Copies the template order's rows of one table for the orders i where `where` holds. */
async function clone(table: string, over: Record<string, string>, key: string, where = '1') {
  const cols = (await q(`SELECT name FROM pragma_table_info('${table}')`)).map(c => `${c.name}`);
  await q(
    `WITH RECURSIVE g(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM g WHERE i < ${ORDERS})
     INSERT INTO ${table} (${cols.join(',')})
     SELECT ${cols.map(c => over[c] ?? `t.${c}`).join(',')} FROM ${table} t, g WHERE t.${key} = ? AND ${where}`,
    template
  );
}
const addReceipts = (where: string) =>
  clone(
    'fiscal_documents',
    { id: "'f-'||g.i", order_id: "'o-'||g.i", serial: '1000+g.i', number: "'R-'||g.i" },
    'order_id',
    where
  );

beforeAll(async () => {
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  await stub().moneyOp(STORE, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  await q(
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', 'o')`,
    STORE
  );
  await q(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Shirt', 'shirt', 25000, 100, 'active')`,
    STORE
  );
  const made = await op<{ orderId: string; total: number }>('createOrder', {
    lines: [{ productId: 'p1', quantity: 1 }],
    shippingAddress: { name: 'A' },
    paymentMethod: 'cod',
  });
  template = made.orderId;
  await op('paymentCreate', { orderId: template, provider: 'cod', amount: made.total });
  const paid = await op<{ receipts: Array<{ status: string }> }>('codMarkPaid', {
    orderIds: [template],
  });
  expect(paid.receipts.map(r => r.status)).toEqual(['issued']);
  await clone(
    'orders',
    {
      id: "'o-'||g.i",
      order_number: "'N-'||g.i",
      created_at: `${PAID} - g.i * ${MINUTE}`,
      idempotency_key: 'NULL',
      checkout_idempotency_key: 'NULL',
    },
    'id'
  );
  await clone(
    'payments',
    {
      id: "'p-'||g.i",
      order_id: "'o-'||g.i",
      paid_at: `${PAID} - g.i * ${MINUTE}`,
      transaction_id: 'NULL',
      idempotency_key: 'NULL',
    },
    'order_id'
  );
}, 300_000);

describe(`paid orders without a receipt, on ${ORDERS} paid orders`, () => {
  // Receipts are only ever added, so the cases run from many missing to none.
  it.each([
    ['many', 10, 'g.i % 10 <> 0'],
    ['few', 250, 'g.i % 10 = 0 AND g.i % 250 <> 0'],
    ['none', Infinity, 'g.i % 250 = 0'],
  ] as const)(
    '%s missing: the list and the hourly repair read a few rows per order',
    async (name, every, receipts) => {
      await addReceipts(receipts);
      const missing = Array.from({ length: ORDERS }, (_, n) => n + 1).filter(i => i % every === 0);
      const inWindow = missing.filter(i => PAID - i * MINUTE >= WINDOW);

      const list = await measured(db =>
        codReceiptPendingListOp(db, STORE, { retryAfterMs: WINDOW, take: 50 })
      );
      expect(list.answer.total).toBe(missing.length);
      expect(list.answer.retryable).toBe(inWindow.length);
      expect(list.answer.orders.map(o => [o.id, o.paidAt, o.canRetry])).toEqual(
        missing.slice(0, 50).map(i => [`o-${i}`, PAID - i * MINUTE, true])
      );

      const repair = await measured(db =>
        codReceiptRepairOp(db, STORE, { paidAfterMs: WINDOW, take: 1 })
      );
      // (the copies have no lines, so the one it picks up is answered as failed: only what it reads counts here)
      expect(repair.answer.repaired.length + repair.answer.failed.length).toBe(
        Math.min(1, inWindow.length)
      );
      const marker = await measured(db =>
        codReceiptPendingOp(db, STORE, { orderIds: Array.from({ length: 90 }, (_, i) => `o-${i}`) })
      );
      const stale = await measured(db =>
        codReceiptStaleCountOp(db, STORE, { paidBeforeMs: WINDOW, sinceMs: 0 })
      );
      expect(stale.answer.missing).toBe(missing.length - inWindow.length);

      console.log(
        `rows read, ${name} (${missing.length}) missing: list ${list.total}, repair select ${repair.reads[0]}, marker of 90 ${marker.total}, stale count ${stale.total}`
      );
      expect(list.total).toBeLessThan(3 * ORDERS + 10 * missing.length);
      expect(repair.reads[0]).toBeLessThan(5 * ORDERS + 10 * missing.length);
      expect(marker.total).toBeLessThan(90 * 6);
      expect(stale.total).toBeLessThan(5 * ORDERS);
    },
    300_000
  );
});
