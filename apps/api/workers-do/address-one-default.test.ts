// A shopper who has an address has exactly one default: after a save, a change of the default, a delete, and on an address book
// that already holds several defaults. The real router on a real StoreDO. Stubbed: sign-in (the shopper comes from headers) and
// the queue client. The first save is covered by address-double-save.test.ts.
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
const PORT = 4913;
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
        .status(err.statusCode ?? 500)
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
interface Saved {
  id: string;
  address1: string;
  isDefault: boolean;
  createdAt: string;
}

async function book() {
  const storeId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(storeId));
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'Shop', ?1, 'owner', 'do', 'active', ?2, ?2)"
  )
    .bind(storeId, Date.now())
    .run();
  await stub.moneyOp(storeId, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store

  const send = async (method: string, path: string, body?: object, as = userId) => {
    const text = body ? JSON.stringify(body) : undefined;
    const res = await inRequest(() =>
      handleAsNodeRequest(
        PORT,
        new Request(`http://x/addresses${path}`, {
          method,
          headers: {
            'x-test-user': as,
            'x-test-store': storeId,
            ...(text !== undefined && {
              'content-type': 'application/json',
              // body-parser reads nothing without it
              'content-length': String(new TextEncoder().encode(text).length),
            }),
          },
          body: text,
        })
      )
    );
    const answer = await res.text();
    return { status: res.status, text: answer, data: JSON.parse(answer).data };
  };
  const add = async (body: object = {}, as = userId): Promise<Saved> => {
    const res = await send('POST', '', { ...ADDRESS, ...body }, as);
    expect(res.status, res.text).toBe(201);
    return res.data.address;
  };
  const list = async (as = userId): Promise<Saved[]> =>
    (await send('GET', '', undefined, as)).data.addresses;
  const defaults = async (as = userId) => (await list(as)).filter(a => a.isDefault).map(a => a.id);
  /** Rows as they were written before the rule: every one in `marked` a default, the first in `ids` the oldest. */
  const rewrite = (ids: string[], marked: string[]) =>
    runInDurableObject(stub, (_i, s) => {
      ids.forEach((id, n) =>
        s.storage.sql.exec(
          'UPDATE addresses SET created_at = ?, is_default = ? WHERE id = ?',
          1_700_000_000_000 + n * 1000,
          marked.includes(id) ? 1 : 0,
          id
        )
      );
    });
  return { userId, send, add, list, defaults, rewrite };
}

describe('a save', () => {
  it('the first address is the default even when the form sends the box unticked', async () => {
    const b = await book();
    const first = await b.add({ isDefault: false });
    expect(first.isDefault).toBe(true);
    expect(await b.defaults()).toEqual([first.id]);
  });

  it('a later address takes the default only when it is asked to', async () => {
    const b = await book();
    const first = await b.add();
    const second = await b.add({ isDefault: false });
    expect(second.isDefault).toBe(false);
    expect(await b.defaults()).toEqual([first.id]);
    const third = await b.add({ isDefault: true });
    expect(third.isDefault).toBe(true);
    expect(await b.defaults()).toEqual([third.id]);
    expect(await b.list()).toHaveLength(3);
  });
});

describe('changing the default', () => {
  it('moves it, and an edit without the mark leaves it where it is', async () => {
    const b = await book();
    const first = await b.add();
    const second = await b.add();
    const moved = await b.send('PUT', `/${second.id}`, { isDefault: true });
    expect(moved.status, moved.text).toBe(200);
    expect(moved.data.address).toMatchObject({ id: second.id, isDefault: true });
    expect(await b.defaults()).toEqual([second.id]);

    const edited = await b.send('PUT', `/${first.id}`, { address1: '2 Example Street' });
    expect(edited.data.address).toMatchObject({ address1: '2 Example Street', isDefault: false });
    expect(await b.defaults()).toEqual([second.id]);
  });

  it('requests at the same moment for different addresses leave one default', async () => {
    const b = await book();
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push((await b.add()).id);
    const results = await Promise.all(ids.map(id => b.send('PUT', `/${id}`, { isDefault: true })));
    for (const r of results) expect(r.status, r.text).toBe(200);
    expect(await b.defaults()).toHaveLength(1);
  });

  it('taking the mark off hands it to the newest other address; an only address keeps it', async () => {
    const b = await book();
    const first = await b.add();
    await b.send('PUT', `/${first.id}`, { isDefault: false });
    expect(await b.defaults()).toEqual([first.id]);

    const second = await b.add();
    const third = await b.add();
    await b.rewrite([first.id, second.id, third.id], [first.id]);
    await b.send('PUT', `/${first.id}`, { isDefault: false });
    expect(await b.defaults()).toEqual([third.id]);
  });
});

describe('deleting', () => {
  it('the default hands the mark to the newest remaining address and deletes nothing else', async () => {
    const b = await book();
    const first = await b.add();
    const second = await b.add();
    const third = await b.add();
    await b.rewrite([first.id, second.id, third.id], [first.id]);
    const res = await b.send('DELETE', `/${first.id}`);
    expect(res.status, res.text).toBe(200);
    expect(await b.defaults()).toEqual([third.id]);
    expect((await b.list()).map(a => a.id).sort()).toEqual([second.id, third.id].sort());
  });

  it('another address leaves the default alone; the last one leaves an empty book', async () => {
    const b = await book();
    const first = await b.add();
    const second = await b.add();
    await b.send('DELETE', `/${second.id}`);
    expect(await b.defaults()).toEqual([first.id]);
    await b.send('DELETE', `/${first.id}`);
    expect(await b.list()).toEqual([]);
    expect((await b.send('DELETE', `/${first.id}`)).status).toBe(404);
  });
});

describe('an address book that already holds several defaults', () => {
  async function old() {
    const b = await book();
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push((await b.add()).id);
    await b.rewrite(ids, ids.slice(0, 3)); // three defaults; the newest address is not one of them
    expect(await b.defaults()).toHaveLength(3);
    return { b, ids };
  }

  it('the next save keeps the newest default, the one listed first, and every address', async () => {
    const { b, ids } = await old();
    expect((await b.list())[0].id).toBe(ids[2]);
    const added = await b.add({ isDefault: false });
    expect(await b.defaults()).toEqual([ids[2]]);
    expect((await b.list()).map(a => a.id).sort()).toEqual([...ids, added.id].sort());
  });

  it('an edit and a delete tidy it up too', async () => {
    const one = await old();
    await one.b.send('PUT', `/${one.ids[0]}`, { address1: '3 Example Street' });
    expect(await one.b.defaults()).toEqual([one.ids[2]]);
    expect(await one.b.list()).toHaveLength(4);

    const two = await old();
    await two.b.send('DELETE', `/${two.ids[2]}`);
    expect(await two.b.defaults()).toEqual([two.ids[1]]);
    expect(await two.b.list()).toHaveLength(3);
  });

  it("never touches another shopper's addresses", async () => {
    const { b, ids } = await old();
    const other = crypto.randomUUID();
    const theirs = await b.add({}, other);
    expect(await b.defaults()).toHaveLength(3);
    expect((await b.send('PUT', `/${ids[0]}`, { isDefault: true }, other)).status).toBe(404);
    expect((await b.send('DELETE', `/${ids[0]}`, undefined, other)).status).toBe(404);
    await b.add();
    expect(await b.defaults(other)).toEqual([theirs.id]);
    expect(await b.list()).toHaveLength(5);
  });
});
