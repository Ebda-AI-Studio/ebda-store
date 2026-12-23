import { createServer } from 'node:http';
import express, { type NextFunction, type Request, type Response } from 'express';
import { handleAsNodeRequest } from 'cloudflare:node';
import { applyD1Migrations, env, runInDurableObject } from 'cloudflare:test';
import { doSyncSql, encodeRpc } from '@ebda-src/repo';
import { createPostgresRemovedClient, runWithRequestDb } from '@ebda/database';
import { beforeAll, expect, it, vi } from 'vitest';
import { issueSaleDocument } from '../../../packages/repo/src/do/fiscal';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import type { StoreDO } from '../src/cf/store-do/store-do';

const { pass, send } = vi.hoisted(() => ({
  pass: (_req: Request, _res: Response, next: NextFunction) => next(),
  send: vi.fn(async (event: { name: string }) => {
    if (event.name === 'order/refunded') throw new Error('Refund event queue unavailable');
  }),
}));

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
  featureService: { isFeatureEnabled: async () => false },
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

it('reports the committed partial refund and failed side effects on the first HTTP response and replay', async () => {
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
