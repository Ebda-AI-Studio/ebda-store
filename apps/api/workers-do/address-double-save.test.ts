// A shopper's first address saved many times at once (a double tap, a retried request) through the real router on a real
// StoreDO. POST /addresses counts the addresses and then writes, with nothing between the two, so every request that counted
// zero makes its own row the default. Whether identical addresses should be merged is not decided, so this asserts only the
// rule the route states itself: one default. Stubbed: sign-in (the shopper comes from headers) and the queue client.
import { createServer } from 'node:http';
import express from 'express';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { handleAsNodeRequest } from 'cloudflare:node';
import { encodeRpc } from '@ebda-src/repo';
import { createPostgresRemovedClient, runWithRequestDb } from '@ebda/database';
import type { NextFunction, Request, Response } from 'express';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

vi.mock('@sentry/node', () => import('../src/cf/stubs/sentry-node'));
vi.mock('@sentry/profiling-node', () => import('../src/cf/stubs/sentry-profiling-node'));
vi.mock('../src/lib/inngest/client', () => ({
  inngest: { send: vi.fn(async () => undefined), createFunction: () => ({}) },
}));
vi.mock('../src/middleware/auth', async orig => ({
  ...(await orig<object>()),
  authenticate: (req: Request, _res: Response, next: NextFunction) => {
    req.user = {
      userId: String(req.headers['x-test-user']),
      storeId: String(req.headers['x-test-store']),
      role: 'customer',
    } as unknown as Request['user'];
    next();
  },
}));

import '../src/lib/store-scope-resolver';
import addressRoutes from '../src/routes/address.routes';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const PORT = 4912;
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
  app.use('/addresses', addressRoutes);
  app.use(
    (
      err: { statusCode?: number; code?: string; name?: string; message?: string },
      _req: Request,
      res: Response,
      _next: NextFunction
    ) =>
      res
        .status(err.statusCode ?? (err.name === 'ZodError' ? 400 : 500))
        .json({ error: { code: err.code ?? err.name, message: err.message } })
  );
  createServer(app).listen(PORT);
});

const ADDRESS = {
  firstName: 'Test',
  lastName: 'Shopper',
  address1: '1 Example Street',
  country: 'Egypt',
};

async function shopper() {
  const storeId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(storeId));
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'Shop', ?1, 'owner', 'do', 'active', ?2, ?2)"
  )
    .bind(storeId, Date.now())
    .run();
  await stub.moneyOp(storeId, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  const save = async () => {
    const body = JSON.stringify(ADDRESS);
    const res = await inRequest(() =>
      handleAsNodeRequest(
        PORT,
        new Request('http://x/addresses', {
          method: 'POST',
          headers: {
            'x-test-user': userId,
            'x-test-store': storeId,
            'content-type': 'application/json',
            // body-parser reads nothing without it
            'content-length': String(new TextEncoder().encode(body).length),
          },
          body,
        })
      )
    );
    return { status: res.status, text: await res.text() };
  };
  const count = (where: string) =>
    runInDurableObject(
      stub,
      (_i, s) =>
        s.storage.sql.exec(`SELECT count(*) AS n FROM addresses WHERE ${where}`, userId).one()
          .n as number
    );
  return { save, count };
}

describe('saving the first address more than once', () => {
  it('one save after another keeps one default', async () => {
    const s = await shopper();
    for (let i = 0; i < 2; i++) {
      const res = await s.save();
      expect(res.status, res.text).toBe(201);
    }
    expect(await s.count('user_id = ? AND is_default = 1')).toBe(1);
  });

  it('30 saves at the same moment keep one default', async () => {
    const s = await shopper();
    const results = await Promise.all(Array.from({ length: 30 }, () => s.save()));
    for (const res of results) expect(res.status, res.text).toBe(201);
    expect(await s.count('user_id = ? AND is_default = 1')).toBe(1);
  });
});
