// A payment link is only handed out for an order that can still be paid: the merchant's route and the chat bridge, on workerd with
// a real StoreDO and the platform D1. Stubbed: sign-in (the user comes from a header), the rate limiter, the audit write, alerts
// and the gateway, which counts what it is asked to open.
import { createServer } from 'node:http';
import express from 'express';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { handleAsNodeRequest } from 'cloudflare:node';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import { createPostgresRemovedClient, runWithRequestDb } from '@ebda/database';
import type { NextFunction, Request, Response } from 'express';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

const gateway = vi.hoisted(() => ({
  opened: [] as string[],
  /** runs while the gateway is answering */
  during: null as null | (() => Promise<unknown>),
}));
vi.mock('@sentry/node', () => import('../src/cf/stubs/sentry-node'));
vi.mock('@sentry/profiling-node', () => import('../src/cf/stubs/sentry-profiling-node'));
vi.mock('../src/middleware/auth', async orig => ({
  ...(await orig<object>()),
  authenticate: (req: Request, _res: Response, next: NextFunction) => {
    req.user = {
      userId: String(req.headers['x-test-user']),
      role: 'store_admin',
    } as Request['user'];
    next();
  },
}));
vi.mock('../src/middleware/security', async orig => ({
  ...(await orig<object>()),
  auditLog: vi.fn(async () => undefined),
  writeLimiter: (_q: Request, _s: Response, next: NextFunction) => next(),
}));
vi.mock('../src/services/alerts.service', () => ({ sendAlert: vi.fn(async () => ({})) }));
vi.mock('../src/services/payment-providers/credentials', async orig => ({
  ...(await orig<object>()),
  toProviderCredentials: () => ({ apiKey: 'stub' }),
}));
vi.mock('../src/services/payment-providers/v2-bridge', async orig => ({
  ...(await orig<object>()),
  V2ProviderBridge: class {
    name = 'paymob';
    async createPayment(r: { orderId: string }) {
      gateway.opened.push(r.orderId);
      await gateway.during?.();
      const id = `inv-${crypto.randomUUID()}`;
      return {
        success: true,
        transactionId: id,
        invoiceId: id,
        paymentUrl: `https://pay.example.test/${id}`,
      };
    }
  },
}));

import '../src/lib/store-scope-resolver';
import orderRoutes from '../src/routes/order.routes';
import { createDoPort } from '../src/lib/wa/bridge/do-port';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const PORT = 4874;
const inRequest = <T>(f: () => Promise<T>) =>
  runWithRequestDb(() => createPostgresRemovedClient(() => undefined), f);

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
beforeEach(() => {
  gateway.opened.length = 0;
  gateway.during = null;
});

async function shopWithOrder() {
  const id = crypto.randomUUID();
  const owner = `owner-${id}`;
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(id));
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(
      stub,
      (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Array<Record<string, unknown>>
    );
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'Shop', ?1, ?2, 'do', 'active', ?3, ?3)"
  )
    .bind(id, owner, Date.now())
    .run();
  await stub.moneyOp(id, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  await q(
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', ?)`,
    id,
    owner
  );
  await q(
    `INSERT INTO payment_configs (id, store_id, provider, is_enabled, is_default) VALUES ('pc', ?, 'paymob', 1, 1)`,
    id
  );
  await q(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Shirt', 'shirt', 25000, 100, 'active')`,
    id
  );
  const made = (await stub.moneyOp(
    id,
    'createOrder',
    encodeRpc({
      lines: [{ productId: 'p1', quantity: 1 }],
      shippingAddress: { name: 'A', firstName: 'A' },
      paymentMethod: 'paymob',
    })
  )) as { ok: true; json: string } | { ok: false; code: string };
  if (!made.ok) throw new Error(`createOrder refused ${made.code}`);
  const { orderId } = decodeRpc<{ orderId: string }>(made.json);
  const close = (status: 'cancelled' | 'refunded') =>
    q('UPDATE orders SET status = ? WHERE id = ?', status, orderId);
  /** the money side alone: the order itself still stands */
  const settle = (paymentStatus: 'paid' | 'refunded' | 'disputed') =>
    q(
      "UPDATE orders SET status = 'delivered', payment_status = ? WHERE id = ?",
      paymentStatus,
      orderId
    );
  const payments = async () => (await q('SELECT id FROM payments')).length;
  const viaRoute = async () => {
    const res = await inRequest(() =>
      handleAsNodeRequest(
        PORT,
        new Request(`http://x/stores/${id}/orders/${orderId}/payment-link`, {
          method: 'POST',
          headers: { 'x-test-user': owner, 'content-type': 'application/json' },
          body: '{}',
        })
      )
    );
    const text = await res.text();
    return { status: res.status, text, code: JSON.parse(text).error?.code as string | undefined };
  };
  const viaBridge = () =>
    inRequest(() => createDoPort().issuePaymentLink(id, orderId)).then(
      r => ({ url: r.url, reason: null }),
      (err: { reason?: string; message: string }) => ({
        url: null,
        reason: err.reason ?? `threw ${err.message}`,
      })
    );
  return { close, settle, payments, viaRoute, viaBridge };
}

describe('a payment link is only issued for an order that can still be paid', () => {
  it('an open order gets its link, from the route and from the bridge', async () => {
    const a = await shopWithOrder();
    const route = await a.viaRoute();
    expect(route.status, route.text).toBe(200);
    expect(route.text).toContain('https://pay.example.test/');
    const b = await shopWithOrder();
    expect((await b.viaBridge()).url).toContain('https://pay.example.test/');
    expect(gateway.opened).toHaveLength(2);
    expect([await a.payments(), await b.payments()]).toEqual([1, 1]);
  });

  it.each(['cancelled', 'refunded'] as const)(
    'a %s order: the route answers 409 and the gateway is never asked',
    async status => {
      const s = await shopWithOrder();
      await s.close(status);
      const r = await s.viaRoute();
      expect(r.status, r.text).toBe(409);
      expect(r.code).toBe('ORDER_NOT_PAYABLE');
      expect(gateway.opened).toEqual([]);
      expect(await s.payments()).toBe(0);
    }
  );

  it.each(['cancelled', 'refunded'] as const)(
    'a %s order: the bridge refuses and the gateway is never asked',
    async status => {
      const s = await shopWithOrder();
      await s.close(status);
      expect(await s.viaBridge()).toEqual({ url: null, reason: 'invalid' });
      expect(gateway.opened).toEqual([]);
      expect(await s.payments()).toBe(0);
    }
  );

  it.each([
    ['paid', 400, 'ALREADY_PAID'],
    ['refunded', 409, 'ORDER_NOT_PAYABLE'],
    ['disputed', 409, 'ORDER_ALREADY_PAID'],
  ] as const)(
    'a standing order whose payment is %s: no link from the route or the bridge, the gateway is never asked',
    async (paymentStatus, status, code) => {
      const s = await shopWithOrder();
      await s.settle(paymentStatus);
      const r = await s.viaRoute();
      expect([r.status, r.code], r.text).toEqual([status, code]);
      expect(await s.viaBridge()).toEqual({ url: null, reason: 'invalid' });
      expect(gateway.opened).toEqual([]);
      expect(await s.payments()).toBe(0);
    }
  );

  it('an order paid while the gateway answers: no second link is handed out, the opened payment stays on record', async () => {
    const a = await shopWithOrder();
    gateway.during = () => a.settle('paid');
    const r = await a.viaRoute();
    expect([r.status, r.code], r.text).toEqual([409, 'ORDER_ALREADY_PAID']);
    expect(r.text).not.toContain('pay.example.test');
    expect(await a.payments()).toBe(1);
    const b = await shopWithOrder();
    gateway.during = () => b.settle('paid');
    expect(await b.viaBridge()).toEqual({ url: null, reason: 'invalid' });
    expect(await b.payments()).toBe(1);
  });

  it('an order closed while the gateway answers: no link is handed out, the opened payment stays on record', async () => {
    const a = await shopWithOrder();
    gateway.during = () => a.close('cancelled');
    const r = await a.viaRoute();
    expect(r.status, r.text).toBe(409);
    expect(r.text).not.toContain('pay.example.test');
    expect(await a.payments()).toBe(1);
    const b = await shopWithOrder();
    gateway.during = () => b.close('cancelled');
    expect(await b.viaBridge()).toEqual({ url: null, reason: 'invalid' });
    expect(await b.payments()).toBe(1);
  });
});
