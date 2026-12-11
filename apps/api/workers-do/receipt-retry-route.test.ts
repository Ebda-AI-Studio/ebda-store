// Row 713: the merchant's list of paid orders without a receipt, and its retry, through the order routes on workerd with real
// StoreDOs and the platform D1. Real: the routes, the store access check, the permission check, the DO ops. Stubbed: sign-in (the
// user comes from a header), the rate limiter, the audit write and the alert. A pending order is made the way it happens: the cash
// is recorded while the receipt cannot be issued (no store profile), then the profile comes back.
import { createServer } from 'node:http';
import express from 'express';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { handleAsNodeRequest } from 'cloudflare:node';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import { createPostgresRemovedClient, runWithRequestDb } from '@ebda/database';
import type { NextFunction, Request, Response } from 'express';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

vi.mock('@sentry/node', () => import('../src/cf/stubs/sentry-node'));
vi.mock('@sentry/profiling-node', () => import('../src/cf/stubs/sentry-profiling-node'));
vi.mock('../src/middleware/auth', async orig => ({
  ...(await orig<object>()),
  authenticate: (req: Request, _res: Response, next: NextFunction) => {
    req.user = {
      userId: String(req.headers['x-test-user']),
      role: String(req.headers['x-test-role'] ?? 'store_admin'),
    } as Request['user'];
    next();
  },
}));
vi.mock('../src/middleware/security', async orig => ({
  ...(await orig<object>()),
  auditLog: vi.fn(async () => undefined),
  writeLimiter: (_q: Request, _s: Response, next: NextFunction) => next(),
  adminReadLimiter: (_q: Request, _s: Response, next: NextFunction) => next(),
}));
vi.mock('../src/services/alerts.service', () => ({ sendAlert: vi.fn(async () => ({})) }));

import '../src/lib/store-scope-resolver';
import orderRoutes from '../src/routes/order.routes';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const PORT = 4873;
const DAY = 86_400_000;

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  for (const key of [
    'customer_auth_cutover.__all',
    'platform_cutover.access',
    'platform_cutover.platform',
  ])
    await e.PLATFORM_DB.prepare(
      `INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?1, '{"on":true}')`
    )
      .bind(key)
      .run();
  const app = express();
  app.use(express.json());
  app.use('/stores/:storeId/orders', orderRoutes);
  app.use(
    (
      err: { statusCode?: number; code?: string; message?: string },
      _req: Request,
      res: Response,
      _next: NextFunction
    ) => res.status(err.statusCode ?? 500).json({ error: { code: err.code, message: err.message } })
  );
  createServer(app).listen(PORT);
});

type PendingData = {
  total?: number;
  retryable?: number;
  retryWindowDays: number;
  orders?: Array<{ id: string; orderNumber: string; total: number; canRetry: boolean }>;
};
async function http<T>(method: string, path: string, user: string, role = 'store_admin') {
  const res = await runWithRequestDb(
    () => createPostgresRemovedClient(() => undefined),
    () =>
      handleAsNodeRequest(
        PORT,
        new Request(`http://x${path}`, {
          method,
          headers: { 'x-test-user': user, 'x-test-role': role },
        })
      )
  );
  const text = await res.text();
  return { status: res.status, text, data: (JSON.parse(text) as { data: T }).data };
}
const list = (store: string, user: string, role?: string) =>
  http<PendingData>('GET', `/stores/${store}/orders/receipts/pending`, user, role);
const retry = (store: string, user: string, role?: string) =>
  http<{ issued: number; failed: number }>(
    'POST',
    `/stores/${store}/orders/receipts/retry`,
    user,
    role
  );

async function shop() {
  const id = crypto.randomUUID();
  const owner = `owner-${id}`;
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(id));
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(
      stub,
      (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Array<Record<string, unknown>>
    );
  const op = async <T>(name: string, args: object): Promise<T> => {
    const a = (await stub.moneyOp(id, name, encodeRpc(args))) as
      | { ok: true; json: string }
      | { ok: false; code: string };
    if (!a.ok) throw new Error(`${name} refused ${a.code}`);
    return decodeRpc<T>(a.json);
  };
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'Shop', ?1, ?2, 'do', 'active', ?3, ?3)"
  )
    .bind(id, owner, Date.now())
    .run();
  await stub.moneyOp(id, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  const profile = (on: boolean) =>
    on
      ? q(
          `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', ?)`,
          id,
          owner
        )
      : q('DELETE FROM store_profile');
  await profile(true);
  await q(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Shirt', 'shirt', 25000, 100, 'active')`,
    id
  );
  /** A COD order whose cash was recorded `daysAgo` days ago and whose receipt failed. */
  const pending = async (daysAgo = 1): Promise<string> => {
    const { orderId, total } = await op<{ orderId: string; total: number }>('createOrder', {
      lines: [{ productId: 'p1', quantity: 1 }],
      shippingAddress: { name: 'A' },
      paymentMethod: 'cod',
    });
    await op('paymentCreate', { orderId, provider: 'cod', amount: total });
    await profile(false);
    const paid = await op<{ receipts: Array<{ status: string }> }>('codMarkPaid', {
      orderIds: [orderId],
    });
    expect(paid.receipts.map(r => r.status)).toEqual(['pending']);
    await profile(true);
    await q(
      'UPDATE payments SET paid_at = ? WHERE order_id = ?',
      Date.now() - daysAgo * DAY,
      orderId
    );
    return orderId;
  };
  const receipts = async (orderId: string) =>
    (await q('SELECT number FROM fiscal_documents WHERE order_id = ?', orderId)).map(
      r => r.number as string
    );
  /** The whole order comes back and the money is handed over in cash, while the receipt still cannot be issued. */
  const returnedInCash = async (orderId: string) => {
    await q("UPDATE orders SET status = 'delivered' WHERE id = ?", orderId);
    const item = (await q('SELECT id, total FROM order_items WHERE order_id = ?', orderId))[0];
    const returnId = crypto.randomUUID();
    const now = Date.now();
    await q(
      `INSERT INTO returns (id, store_id, order_id, customer_id, return_number, type, status, reason, refund_amount, created_at, updated_at)
       VALUES (?, ?, ?, 'cust', ?, 'return', 'received', 'x', ?, ?, ?)`,
      returnId,
      id,
      orderId,
      `RET-${returnId}`,
      item.total,
      now,
      now
    );
    await q(
      `INSERT INTO return_items (id, return_id, order_item_id, product_id, product_name, quantity, reason) VALUES (?, ?, ?, 'p1', 'Shirt', 1, 'x')`,
      `${returnId}-1`,
      returnId,
      item.id
    );
    await profile(false);
    await op('returnClaim', { returnId, refundMethod: 'cash' });
    await op('returnFinish', { returnId, refundMethod: 'cash', userId: 'u' });
    // the refund's own job runs while the receipt still fails: there is nothing to credit yet
    const job = () =>
      op<{ document: unknown }>('fiscalRefund', {
        orderId,
        refundRef: `order:${orderId}:full`,
        amount: 'refunded',
      });
    expect((await job()).document).toBeNull();
    await profile(true);
    return { job };
  };
  const documents = async (orderId: string) =>
    (
      await q(
        'SELECT doc_type, total_amount FROM fiscal_documents WHERE order_id = ? ORDER BY doc_type',
        orderId
      )
    ).map(r => [r.doc_type, r.total_amount]);
  return { id, owner, q, op, profile, pending, receipts, returnedInCash, documents };
}
const idsOf = (d: PendingData) => (d.orders ?? []).map(o => o.id).sort();

describe('paid orders without a receipt: the merchant list and its retry', () => {
  it('lists them; pressing retry twice issues one receipt per order', async () => {
    const s = await shop();
    const none = await list(s.id, s.owner);
    expect(none.status, none.text).toBe(200);
    expect(none.data).toEqual({ retryWindowDays: 30, total: 0, retryable: 0, orders: [] });

    const ids = [await s.pending(1), await s.pending(2)];
    const before = (await list(s.id, s.owner)).data;
    expect(before).toMatchObject({ total: 2, retryable: 2 });
    expect(idsOf(before)).toEqual([...ids].sort());

    const first = await retry(s.id, s.owner);
    expect(first.status, first.text).toBe(200);
    expect(first.data).toEqual({ issued: 2, failed: 0 });
    const numbers = [await s.receipts(ids[0]), await s.receipts(ids[1])];
    expect(numbers.map(n => n.length)).toEqual([1, 1]);
    expect(numbers[0][0]).not.toBe(numbers[1][0]);

    expect((await retry(s.id, s.owner)).data).toEqual({ issued: 0, failed: 0 });
    expect([await s.receipts(ids[0]), await s.receipts(ids[1])]).toEqual(numbers);
    expect((await list(s.id, s.owner)).data).toMatchObject({ total: 0, retryable: 0, orders: [] });
  });

  it('two retries at the same moment issue one receipt per order', async () => {
    const s = await shop();
    const ids = [await s.pending(), await s.pending(), await s.pending()];
    const both = await Promise.all([retry(s.id, s.owner), retry(s.id, s.owner)]);
    expect(both.map(r => r.status)).toEqual([200, 200]);
    expect(both[0].data.issued + both[1].data.issued).toBe(3);
    const numbers = (await Promise.all(ids.map(s.receipts))).map(n => {
      expect(n).toHaveLength(1);
      return n[0];
    });
    expect(new Set(numbers).size).toBe(3);
  });

  it('an order paid before the repair window stays listed as out of reach and the retry leaves it', async () => {
    const s = await shop();
    const old = await s.pending(40);
    const fresh = await s.pending(1);
    const before = (await list(s.id, s.owner)).data;
    expect(before).toMatchObject({ total: 2, retryable: 1 });
    expect(Object.fromEntries(before.orders!.map(o => [o.id, o.canRetry]))).toEqual({
      [old]: false,
      [fresh]: true,
    });
    // the order page's own read says the same
    const marker = await s.op<{ pending: string[]; retryable: string[] }>('codReceiptPending', {
      orderIds: [old, fresh, fresh],
      retryAfterMs: Date.now() - 30 * DAY,
    });
    expect([[...marker.pending].sort(), marker.retryable]).toEqual([[old, fresh].sort(), [fresh]]);
    expect((await retry(s.id, s.owner)).data).toEqual({ issued: 1, failed: 0 });
    expect(await s.receipts(old)).toEqual([]);
    const after = (await list(s.id, s.owner)).data;
    expect(after).toMatchObject({ total: 1, retryable: 0 });
    expect(idsOf(after)).toEqual([old]);
  });

  it('a retry that fails again says so and leaves the order listed', async () => {
    const s = await shop();
    const id = await s.pending();
    await s.profile(false);
    expect((await retry(s.id, s.owner)).data).toEqual({ issued: 0, failed: 1 });
    expect(idsOf((await list(s.id, s.owner)).data)).toEqual([id]);
  });

  const BOTH = [
    ['receipt', 25000],
    ['refund_receipt', 25000],
  ];
  it('returned in full while the receipt was missing: the retry issues the receipt AND its refund receipt, once', async () => {
    const s = await shop();
    const id = await s.pending();
    const { job } = await s.returnedInCash(id);
    expect(await s.documents(id)).toEqual([]);
    expect((await retry(s.id, s.owner)).data).toEqual({ issued: 1, failed: 0 });
    expect(await s.documents(id)).toEqual(BOTH);
    // a second press and a late replay of the refund's job add nothing
    expect((await retry(s.id, s.owner)).data).toEqual({ issued: 0, failed: 0 });
    await job();
    expect(await s.documents(id)).toEqual(BOTH);
  });

  it('marking the order paid again completes both documents too', async () => {
    const s = await shop();
    const id = await s.pending();
    await s.returnedInCash(id);
    await s.op('codMarkPaid', { orderIds: [id] });
    expect(await s.documents(id)).toEqual(BOTH);
  });

  it('when the refund receipt cannot be issued there is no receipt either, and the order stays listed', async () => {
    const s = await shop();
    const id = await s.pending();
    await s.returnedInCash(id);
    await s.q(
      `CREATE TRIGGER no_refund_receipt BEFORE INSERT ON fiscal_documents WHEN NEW.doc_type = 'refund_receipt'
       BEGIN SELECT RAISE(ABORT, 'no refund receipt'); END`
    );
    expect((await retry(s.id, s.owner)).data).toEqual({ issued: 0, failed: 1 });
    expect(await s.documents(id)).toEqual([]);
    expect(idsOf((await list(s.id, s.owner)).data)).toEqual([id]);
    await s.q('DROP TRIGGER no_refund_receipt');
    expect((await retry(s.id, s.owner)).data).toEqual({ issued: 1, failed: 0 });
    expect(await s.documents(id)).toEqual(BOTH);
  });

  it('a state that cannot be read carries no number, never 0', async () => {
    const s = await shop();
    await s.pending();
    await s.q('ALTER TABLE fiscal_documents RENAME TO fiscal_documents_away');
    const r = await list(s.id, s.owner);
    await s.q('ALTER TABLE fiscal_documents_away RENAME TO fiscal_documents');
    expect(r.status, r.text).toBe(200);
    expect(r.data).toEqual({ retryWindowDays: 30 });
  });

  it('a second store sees and repairs nothing of the first', async () => {
    const a = await shop();
    const b = await shop();
    const mine = await a.pending();
    const theirs = await b.pending();
    // a row of another store inside the same engine is not this store's either (the store_id clause)
    const stray = await b.pending();
    await b.q(`UPDATE orders SET store_id = 'another-store' WHERE id = ?`, stray);

    // through its own store: only its own order
    expect(idsOf((await list(b.id, b.owner)).data)).toEqual([theirs]);
    expect((await retry(b.id, b.owner)).data).toEqual({ issued: 1, failed: 0 });
    expect(await b.receipts(theirs)).toHaveLength(1);
    expect(await b.receipts(stray)).toEqual([]);
    expect(await a.receipts(mine)).toEqual([]);

    // by naming the first store in the URL: refused, nothing leaks, nothing is issued
    const peek = await list(a.id, b.owner);
    expect(peek.status, peek.text).toBe(403);
    expect(peek.text).not.toContain(mine);
    const push = await retry(a.id, b.owner);
    expect(push.status, push.text).toBe(403);
    expect(await a.receipts(mine)).toEqual([]);
  });

  it('a shopper may not read the list, and the platform admin may not retry for the store', async () => {
    const s = await shop();
    const id = await s.pending();
    expect((await list(s.id, 'shopper', 'customer')).status).toBe(403);
    expect((await retry(s.id, 'shopper', 'customer')).status).toBe(403);
    expect((await retry(s.id, 'operator', 'super_admin')).status).toBe(403);
    expect(await s.receipts(id)).toEqual([]);
  });
});
