import { createServer } from 'node:http';
import express, { type NextFunction, type Request, type Response } from 'express';
import { handleAsNodeRequest } from 'cloudflare:node';
import { applyD1Migrations, env, runInDurableObject } from 'cloudflare:test';
import { doSyncSql, encodeRpc } from '@ebda-src/repo';
import { createPostgresRemovedClient, runWithRequestDb } from '@ebda/database';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { issueSaleDocument } from '../../../packages/repo/src/do/fiscal';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import type { StoreDO } from '../src/cf/store-do/store-do';

const { pass, send, queue } = vi.hoisted(() => {
  const queue = { down: false };
  return {
    queue,
    pass: (_req: Request, _res: Response, next: NextFunction) => next(),
    send: vi.fn(async (event: { name: string }) => {
      if (queue.down && event.name === 'order/refunded')
        throw new Error('Refund event queue unavailable');
    }),
  };
});

vi.mock('../src/middleware/auth', async original => ({
  ...(await original<object>()),
  authenticate: (req: Request, _res: Response, next: NextFunction) => {
    req.user = { userId: 'merchant', role: 'store_admin' } as Request['user'];
    next();
  },
  rejectImpersonated: pass,
}));
vi.mock('../src/middleware/store-access', async original => ({
  ...(await original<object>()),
  requireStoreAccess: pass,
}));
vi.mock('../src/middleware/security', async original => ({
  ...(await original<object>()),
  auditLog: vi.fn(async () => undefined),
  writeLimiter: pass,
}));
vi.mock('../src/services/feature.service', () => ({
  featureService: { isFeatureEnabled: async (_s: string, f: string) => f === 'customer_wallet' },
}));
vi.mock('@ebda/database', async original => ({
  ...(await original<typeof import('@ebda/database')>()),
  // Status updates look up the store's display name. All order/return reads stay on the real StoreDO.
  withStore: async (_id: string, fn: (tx: unknown) => unknown) =>
    fn({ store: { findFirst: async () => ({ name: 'Shop' }) } }),
}));
vi.mock('../src/lib/inngest/client', async original => {
  const real = await original<typeof import('../src/lib/inngest/client')>();
  return { ...real, inngest: { ...real.inngest, send } };
});

import '../src/lib/store-scope-resolver';
import orderRoutes from '../src/routes/order.routes';
import { redis } from '../src/services/redis.service';

const bindings = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const PORT = 4882;

beforeAll(async () => {
  setCfBindings(bindings as unknown as CfBindings);
  await applyD1Migrations(bindings.PLATFORM_DB, bindings.TEST_PLATFORM_MIGRATIONS);
  await redis.connect(); // The HTTP idempotency cache uses the real AuthState DO.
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

// only the first test below has the queue down: a refund by amount answers 502 "press again" when its event cannot be queued
afterEach(() => {
  queue.down = false;
});

it('reports the committed partial refund and failed side effects on the first HTTP response and replay', async () => {
  queue.down = true;
  const storeId = crypto.randomUUID();
  const orderId = crypto.randomUUID();
  const lineId = crypto.randomUUID();
  const now = Date.now() - 1000;
  await bindings.PLATFORM_DB.prepare(
    `INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at)
     VALUES (?1, 'Shop', ?1, 'merchant', 'do', 'active', ?2, ?2)`
  )
    .bind(storeId, now)
    .run();

  const stub = bindings.STORE_DO.get(bindings.STORE_DO.idFromName(storeId));
  await stub.moneyOp(storeId, 'cancel', encodeRpc({ orderId: 'missing' })); // bind the StoreDO
  await runInDurableObject(stub, (_instance, state) => {
    const sql = state.storage.sql;
    sql.exec('INSERT INTO store_config (store_id) VALUES (?)', storeId);
    sql.exec(
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'merchant')`,
      storeId,
      storeId
    );
    sql.exec(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status)
       VALUES ('p1', ?, 'Shirt', 'shirt', 5000, 10, 'active')`,
      storeId
    );
    sql.exec(
      `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total,
                           shipping_address, billing_address, delivered_at, created_at, updated_at)
       VALUES (?, ?, 'ORD-1', 'delivered', 'paid', 10000, 10000, '{}', '{}', ?, ?, ?)`,
      orderId,
      storeId,
      now,
      now,
      now
    );
    sql.exec(
      `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total)
       VALUES (?, ?, 'p1', 'Shirt', 2, 5000, 10000)`,
      lineId,
      orderId
    );
    sql.exec(
      `INSERT INTO payments (id, order_id, provider, status, amount, paid_at, created_at, updated_at)
       VALUES ('pay', ?, 'cod', 'completed', 10000, ?, ?, ?)`,
      orderId,
      now,
      now,
      now
    );
    const db = doSyncSql(state.storage);
    db.transactionSync(() => issueSaleDocument(db, { storeId, orderId, now }));
  });

  const reason = 'One shirt returned; cash already handed back';
  const key = crypto.randomUUID();
  const body = JSON.stringify({
    items: [{ orderItemId: lineId, quantity: 1, restock: false }],
    reason,
    refundMethod: 'cash',
    confirmAmount: 5000,
  });
  const refund = async () => {
    const response = await runWithRequestDb(
      () => createPostgresRemovedClient(() => undefined),
      () =>
        handleAsNodeRequest(
          PORT,
          new Request(`http://api.test/stores/${storeId}/orders/${orderId}/partial-refund`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'content-length': String(body.length),
              'idempotency-key': key,
            },
            body,
          })
        )
    );
    const text = await response.text();
    expect(response.status, text).toBe(200);
    return JSON.parse(text);
  };
  const returns = () =>
    runInDurableObject(stub, (_instance, state) =>
      state.storage.sql
        .exec(
          'SELECT id, return_number, status, refund_amount, reason FROM returns WHERE store_id = ? AND order_id = ?',
          storeId,
          orderId
        )
        .toArray()
    );

  const first = await refund();
  const [row, ...duplicates] = await returns();
  expect(duplicates).toEqual([]);
  expect(row).toMatchObject({ status: 'completed', refund_amount: 5000, reason });
  const expected = {
    returnId: row!.id,
    returnNumber: row!.return_number,
    refundAmount: 5000,
    walletAmount: 0,
    needsAttention: true,
    attentionReason: 'post_refund_effects_failed',
  };
  expect(first).toEqual({ success: true, data: { ...expected, replayed: false } });
  expect(await refund()).toEqual({ success: true, data: { ...expected, replayed: true } });
  expect(await returns()).toEqual([row]);
  expect(send.mock.calls.filter(([event]) => event.name === 'order/refunded')).toEqual([
    [expect.objectContaining({ data: expect.objectContaining({ orderId, storeId }) })],
  ]);
});

// REFUND-AMOUNT-CONFIRM-1223: money handed back is recorded only at a confirmed figure, and never below what ticked goods are due.
const HAND = ['cash', 'bank_transfer', 'manual', 'store_credit'];

/** A delivered, paid order: 2 shirts at 5000, with an optional delivery fee. */
async function paid(fee = 0) {
  const storeId = crypto.randomUUID();
  const orderId = crypto.randomUUID();
  const lineId = crypto.randomUUID();
  const now = Date.now() - 1000;
  await bindings.PLATFORM_DB.prepare(
    `INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at)
     VALUES (?1, 'Shop', ?1, 'merchant', 'do', 'active', ?2, ?2)`
  )
    .bind(storeId, now)
    .run();
  const stub = bindings.STORE_DO.get(bindings.STORE_DO.idFromName(storeId));
  await stub.moneyOp(storeId, 'cancel', encodeRpc({ orderId: 'missing' }));
  await runInDurableObject(stub, (_instance, state) => {
    const sql = state.storage.sql;
    sql.exec('INSERT INTO store_config (store_id) VALUES (?)', storeId);
    sql.exec(
      `INSERT INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, 'merchant')`,
      storeId,
      storeId
    );
    sql.exec(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status)
       VALUES ('p1', ?, 'Shirt', 'shirt', 5000, 10, 'active')`,
      storeId
    );
    sql.exec(
      `INSERT INTO orders (id, store_id, customer_id, order_number, status, payment_status, subtotal, shipping, total,
                           shipping_address, billing_address, delivered_at, created_at, updated_at)
       VALUES (?, ?, 'cust', 'ORD-1', 'delivered', 'paid', 10000, ?, ?, '{}', '{}', ?, ?, ?)`,
      orderId,
      storeId,
      fee,
      10000 + fee,
      now,
      now,
      now
    );
    sql.exec(
      `INSERT INTO order_items (id, order_id, product_id, product_name, quantity, price, total)
       VALUES (?, ?, 'p1', 'Shirt', 2, 5000, 10000)`,
      lineId,
      orderId
    );
    sql.exec(
      `INSERT INTO payments (id, order_id, provider, status, amount, paid_at, created_at, updated_at)
       VALUES ('pay', ?, 'cod', 'completed', ?, ?, ?, ?)`,
      orderId,
      10000 + fee,
      now,
      now,
      now
    );
    const db = doSyncSql(state.storage);
    db.transactionSync(() => issueSaleDocument(db, { storeId, orderId, now }));
  });
  const post = async (data: object, key: string = crypto.randomUUID()) => {
    const body = JSON.stringify({ items: [], reason: 'x', refundMethod: 'cash', ...data });
    const response = await runWithRequestDb(
      () => createPostgresRemovedClient(() => undefined),
      () =>
        handleAsNodeRequest(
          PORT,
          new Request(`http://api.test/stores/${storeId}/orders/${orderId}/partial-refund`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'content-length': String(body.length),
              'idempotency-key': key,
            },
            body,
          })
        )
    );
    const answer = (await response.json()) as { error?: { code: string } };
    return response.status === 200 ? 'ok' : `${response.status} ${answer.error?.code}`;
  };
  const made = () =>
    runInDurableObject(stub, (_instance, state) => {
      const n = (sql: string) => state.storage.sql.exec(sql).one().n as number;
      return (
        n('SELECT COUNT(*) AS n FROM returns') +
        n(`SELECT COUNT(*) AS n FROM order_events WHERE to_status = 'partial_refund_recorded'`) +
        n('SELECT COUNT(*) AS n FROM customer_wallets')
      );
    });
  return { post, made, line: [{ orderItemId: lineId, quantity: 1, restock: false }] };
}

it('refuses ticked goods below what is due for every way of handing money back', async () => {
  const s = await paid();
  for (const refundMethod of HAND)
    expect(
      await s.post({ items: s.line, amount: 2500, confirmAmount: 2500, refundMethod }),
      refundMethod
    ).toBe('409 REFUND_BELOW_DUE');
  expect(await s.made()).toBe(0);
});

it('does not let the delivery fee hide a lower goods part', async () => {
  const s = await paid(2000);
  const asked = { items: s.line, shipping: { mode: 'full' }, amount: 5000, confirmAmount: 5000 };
  expect(await s.post(asked)).toBe('409 REFUND_BELOW_DUE');
  expect(await s.made()).toBe(0);
});

it('accepts exactly the rest when the goods are worth more than what is still refundable', async () => {
  const s = await paid();
  expect(await s.post({ amount: 7000, confirmAmount: 7000 })).toBe('ok');
  expect(await s.post({ items: s.line, amount: 3000, confirmAmount: 3000 })).toBe('ok');
});

it('refuses a figure above the cap and records nothing', async () => {
  const s = await paid(2000);
  expect(await s.post({ amount: 99_000, confirmAmount: 12_000 })).toBe('409 REFUND_ABOVE_CAP');
  const fee = { shipping: { mode: 'amount', amount: 2500 }, confirmAmount: 2000 };
  expect(await s.post(fee)).toBe('409 REFUND_ABOVE_CAP');
  expect(await s.made()).toBe(0);
});

it('refuses a missing or different confirmed amount on both paths and leaves no return', async () => {
  const s = await paid();
  for (const data of [{ items: s.line }, { amount: 2000 }]) {
    expect(await s.post(data)).toBe('409 REFUND_AMOUNT_UNCONFIRMED');
    expect(await s.post({ ...data, confirmAmount: 1999 })).toBe('409 REFUND_AMOUNT_UNCONFIRMED');
  }
  expect(await s.made()).toBe(0);
});

it('takes a confirmed lower amount without lines, and answers its retry from the booking', async () => {
  const s = await paid();
  const key = crypto.randomUUID();
  expect(await s.post({ amount: 2000, confirmAmount: 2000 }, key)).toBe('ok');
  expect(await s.post({ amount: 2000 }, key)).toBe('ok');
});
