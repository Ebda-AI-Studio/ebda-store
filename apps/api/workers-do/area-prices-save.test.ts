// What the owner saves in shipping settings is what a shopper pays: the real routes and order engine on workerd with a real StoreDO.
//  - an area that is switched off is really off: not offered, no delivery at 0.00, and an order there is refused;
//  - "free over" is an amount above 0 or nothing. The form used to store a typed -500 as 0, which made every delivery free.
// Stubbed: sign-in (the user comes from a header) and the queue client.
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
vi.mock('../src/lib/inngest/client', () => ({
  inngest: { send: vi.fn(async () => undefined), createFunction: () => ({}) },
}));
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

import '../src/lib/store-scope-resolver';
import shippingRoutes from '../src/routes/shipping.routes';
import { ShippingService } from '../src/services/shipping.service';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const PORT = 4875;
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
  app.use('/stores', shippingRoutes);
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

type Rate = {
  id: string;
  area: string;
  deliveryFee: number;
  freeShippingThreshold: number | null;
  isActive: boolean;
};
const ZAMALEK = {
  governorate: 'Cairo',
  governorateAr: 'القاهرة',
  area: 'Zamalek',
  areaAr: 'الزمالك',
};
const MAADI = { governorate: 'Cairo', governorateAr: 'القاهرة', area: 'Maadi', areaAr: 'المعادي' };
const HELWAN = { governorate: 'Cairo', governorateAr: 'القاهرة', area: 'Helwan', areaAr: 'حلوان' };
const on = (deliveryFee: number) => ({ deliveryFee, isActive: true });
const off = (deliveryFee: number) => ({ deliveryFee, isActive: false });

let nextPhone = 201000000001;

async function shop() {
  const id = crypto.randomUUID();
  const owner = `owner-${id}`;
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(id));
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'Shop', ?1, ?2, 'do', 'active', ?3, ?3)"
  )
    .bind(id, owner, Date.now())
    .run();
  await stub.moneyOp(id, 'cancel', encodeRpc({ orderId: 'nope' })); // binds the store
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => void s.storage.sql.exec(sql, ...p).toArray());
  await q(
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', ?)`,
    id,
    owner
  );
  await q(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Shirt', 'shirt', 25000, 100, 'active')`,
    id
  );
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await inRequest(() =>
      handleAsNodeRequest(
        PORT,
        new Request(`http://x/stores/${path}`, {
          method,
          headers: {
            'x-test-user': owner,
            'content-type': 'application/json',
            // body-parser reads nothing without it
            'content-length': String(new TextEncoder().encode(JSON.stringify(body) ?? '').length),
          },
          body: JSON.stringify(body),
        })
      )
    );
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text) };
  };
  const S = `${id}/shipping/area-rates`;
  const save = (...rates: object[]) => call('PUT', `${S}/bulk`, { rates });
  const stored = async (area: string) =>
    ((await call('GET', S)).json.data.rates as Rate[]).find(r => r.area === area)!;
  /** What the checkout offers and quotes for the area, and what the order engine charges. */
  const shopper = async (area: string) => {
    const offered = (
      (await call('GET', `public/${id}/shipping/area-rates`)).json.data.rates as Rate[]
    ).some(r => r.area === area);
    const quote = (
      await call('POST', `public/${id}/shipping/calculate`, {
        area,
        governorate: 'Cairo',
        orderTotal: 25_000,
      })
    ).json.data;
    const order = (await stub.moneyOp(
      id,
      'createOrder',
      encodeRpc({
        lines: [{ productId: 'p1', quantity: 1 }],
        // another phone each time: one shopper may hold only a few open orders
        shippingAddress: { phone: `${nextPhone++}`, governorate: 'Cairo', area },
        paymentMethod: 'cod',
      })
    )) as { ok: true; json: string } | { ok: false; code: string };
    return {
      offered,
      quote: quote.matched ? quote.shippingCost : 'no delivery',
      order: order.ok ? decodeRpc<{ shipping: number }>(order.json).shipping : order.code,
    };
  };
  return { id, q, call, S, save, stored, shopper };
}

const pays = (amount: number) => ({ offered: true, quote: amount, order: amount });

describe('an area is on or off exactly as it was saved', () => {
  it.each([
    ['free to off', on(0), off(0)],
    ['a price to off', on(4_500), off(4_500)],
    ['a price emptied and off', on(4_500), off(0)],
    ['off to free', off(0), on(0)],
    ['off to a price', off(0), on(4_500)],
  ] as const)('%s', async (_name, before, after) => {
    const s = await shop();
    // a second area stays open, so this is not the shop without any price
    expect((await s.save({ ...ZAMALEK, ...on(6_000) }, { ...MAADI, ...before })).status).toBe(200);
    const closed = await s.shopper('Helwan');
    expect(closed).toMatchObject({ offered: false, quote: 'no delivery' });
    expect(typeof closed.order).toBe('string'); // refused with a code, not sold at 0.00
    const expected = (x: { deliveryFee: number; isActive: boolean }) =>
      x.isActive ? pays(x.deliveryFee) : closed;
    expect(await s.shopper('Maadi')).toEqual(expected(before));
    expect((await s.save({ ...MAADI, ...after })).status).toBe(200);
    expect(await s.stored('Maadi')).toMatchObject(after);
    expect(await s.shopper('Maadi')).toEqual(expected(after));
    expect(await s.shopper('Zamalek')).toEqual(pays(6_000));
  });

  it('an area that is off without a price is not switched on as free by one field', async () => {
    const s = await shop();
    await s.save(
      { ...ZAMALEK, ...on(6_000) },
      { ...MAADI, ...off(0) },
      { ...HELWAN, ...off(3_000) }
    );
    const { id } = await s.stored('Maadi');
    const refused = await s.call('PATCH', `${s.S}/${id}`, { isActive: true });
    expect([refused.status, refused.json.error.code]).toEqual([400, 'DELIVERY_FEE_REQUIRED']);
    expect((await s.stored('Maadi')).isActive).toBe(false);
    // with a 0 said on purpose it is free; an area that has a price needs nothing more
    const free = await s.call('PATCH', `${s.S}/${id}`, { isActive: true, deliveryFee: 0 });
    expect(free.status, free.text).toBe(200);
    expect(await s.shopper('Maadi')).toEqual(pays(0));
    const helwan = await s.call('PATCH', `${s.S}/${(await s.stored('Helwan')).id}`, {
      isActive: true,
    });
    expect(helwan.status, helwan.text).toBe(200);
    expect(await s.shopper('Helwan')).toEqual(pays(3_000));
    expect((await s.call('PATCH', `${s.S}/nope`, { isActive: true })).status).toBe(404);
  });
});

describe('"free over" is an amount above 0, or nothing', () => {
  it.each([0, -1, -50_000])('%i is refused by every way to write it', async bad => {
    const s = await shop();
    await s.save({ ...MAADI, ...on(4_500) });
    const { id } = await s.stored('Maadi');
    const amount = { freeShippingThreshold: bad };
    const answers = [
      await s.save({ ...ZAMALEK, ...on(6_000) }, { ...MAADI, ...on(4_500), ...amount }),
      await s.call('PATCH', `${s.S}/${id}`, amount),
      await s.call('POST', `${s.id}/shipping`, {
        name: 'Zone',
        areas: ['Giza'],
        deliveryFee: 5_000,
        ...amount,
      }),
    ];
    expect(answers.map(a => a.status)).toEqual([400, 400, 400]);
    // the assistant's own way in
    await expect(
      inRequest(() => ShippingService.updateAreaRate(s.id, id, amount))
    ).rejects.toMatchObject({ code: 'INVALID_FREE_OVER' });
    // the file import: a row error, nothing written
    const file = await s.call('POST', `${s.S}/import`, {
      rows: [{ area: 'Maadi', deliveryFee: '45', freeShippingThreshold: String(bad / 100) }],
    });
    expect(file.json.data).toMatchObject({
      upserted: 0,
      errors: [{ reason: 'invalid free-shipping threshold' }],
    });
    expect((await s.stored('Maadi')).freeShippingThreshold).toBeNull();
    expect(await s.stored('Zamalek')).toBeUndefined(); // one bad row: the whole save is refused
    expect(await s.shopper('Maadi')).toEqual(pays(4_500));
  });

  it('a 0 that is already stored gives nobody free delivery; a real amount does', async () => {
    const s = await shop();
    await s.save({ ...MAADI, ...on(4_500) }, { ...ZAMALEK, ...on(6_000) });
    await s.q(`UPDATE shipping_area_rates SET free_shipping_threshold = 0 WHERE area = 'Maadi'`);
    expect(await s.shopper('Maadi')).toEqual(pays(4_500));
    await s.save({ ...MAADI, ...on(4_500), freeShippingThreshold: 25_000 });
    expect(await s.shopper('Maadi')).toEqual(pays(0));
    await s.save({ ...MAADI, ...on(4_500), freeShippingThreshold: 25_001 });
    expect(await s.shopper('Maadi')).toEqual(pays(4_500));
  });
});

describe('every writer of delivery prices (Ruling FREE-OVER-ZERO-1)', () => {
  type Shop = Awaited<ReturnType<typeof shop>>;
  type Write = (s: Shop, deliveryFee: number, freeOver: number | null) => Promise<unknown>;
  const patch = async (
    s: Shop,
    data: { deliveryFee: number; freeShippingThreshold: null | number }
  ) => {
    if (!(await s.stored('Maadi'))) await s.save({ ...MAADI, ...on(9_900) });
    return { id: (await s.stored('Maadi')).id, data };
  };
  const writers: Record<string, Write> = {
    settings: (s, deliveryFee, freeShippingThreshold) =>
      s.save({ ...MAADI, ...on(deliveryFee), freeShippingThreshold }),
    'one rate': async (s, deliveryFee, freeShippingThreshold) => {
      const { id, data } = await patch(s, { deliveryFee, freeShippingThreshold });
      return s.call('PATCH', `${s.S}/${id}`, data);
    },
    assistant: async (s, deliveryFee, freeShippingThreshold) => {
      const { id, data } = await patch(s, { deliveryFee, freeShippingThreshold });
      return inRequest(() => ShippingService.updateAreaRate(s.id, id, data));
    },
    'file import': (s, fee, over) =>
      s.call('POST', `${s.S}/import`, {
        rows: [
          {
            area: 'Maadi',
            deliveryFee: String(fee / 100),
            freeShippingThreshold: over === null ? '' : String(over / 100),
          },
        ],
      }),
  };
  it.each(Object.entries(writers))(
    '%s: free stays free, a price with a "free over" keeps both',
    async (_name, write) => {
      const s = await shop();
      await write(s, 0, null);
      expect(await s.stored('Maadi')).toMatchObject({
        deliveryFee: 0,
        freeShippingThreshold: null,
      });
      expect(await s.shopper('Maadi')).toEqual(pays(0));
      await write(s, 4_500, 25_100); // the test order is 25,000
      expect(await s.shopper('Maadi')).toEqual(pays(4_500));
      await write(s, 4_500, 25_000);
      expect(await s.stored('Maadi')).toMatchObject({
        deliveryFee: 4_500,
        freeShippingThreshold: 25_000,
      });
      expect(await s.shopper('Maadi')).toEqual(pays(0));
    }
  );

  it('the setup question: "free" is a price of 0 everywhere, one price is that price', async () => {
    const s = await shop();
    expect(await inRequest(() => ShippingService.setOneDeliveryPrice(s.id, 0))).toEqual({
      mode: 'free',
    });
    expect(await s.stored('Maadi')).toMatchObject({ deliveryFee: 0, freeShippingThreshold: null });
    expect(await s.shopper('Maadi')).toEqual(pays(0));
    await inRequest(() => ShippingService.setOneDeliveryPrice(s.id, 4_500, { mode: 'free' }));
    expect(await s.shopper('Maadi')).toEqual(pays(4_500));
  });

  it('a zone: free stays free, a price with a "free over" keeps both', async () => {
    for (const [fee, over, want] of [
      [0, undefined, 0],
      [5_000, 25_100, 5_000],
      [5_000, 25_000, 0],
    ] as const) {
      const s = await shop();
      const made = await s.call('POST', `${s.id}/shipping`, {
        name: 'Zone',
        areas: ['Maadi'],
        deliveryFee: fee,
        freeShippingThreshold: over,
      });
      expect(made.status, made.text).toBeLessThan(300);
      expect(await s.shopper('Maadi')).toMatchObject({ quote: want, order: want });
    }
  });

  it('a 0 in the "free over" column of a file is an error of that row, the other rows are saved', async () => {
    const s = await shop();
    const file = await s.call('POST', `${s.S}/import`, {
      rows: [
        { area: 'Maadi', deliveryFee: '45.00', freeShippingThreshold: '0.00' },
        { area: 'Zamalek', deliveryFee: '60.00', freeShippingThreshold: '' },
      ],
    });
    expect(file.json.data).toMatchObject({ upserted: 1, errors: [{ row: 1, area: 'Maadi' }] });
    expect(await s.shopper('Zamalek')).toEqual(pays(6_000));
  });
});
