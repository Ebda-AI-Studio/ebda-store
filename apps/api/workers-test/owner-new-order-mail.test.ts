/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * "A new order came in", to the shop owner, through the REAL path: the built Worker, shops made by the onboarding routes (their
 * data in the Durable Object, the owner's account only in the identity service), a shopper's checkout, the real event, the
 * real Workflow, the real mail queue. Only the mail provider (the EMAIL binding) and the identity service are stand-ins
 * (vitest.workers.config.mts `mailbox`, `accounts-stub`). No real mail can leave.
 *
 * Run: npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/owner-new-order-mail.test.ts
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { DEFAULT_PLAN_SEEDS, EGYPT_GOVERNORATES } from '@ebda/shared';
import { accessToken, authState, identityAccessToken } from './helpers';

type DoAnswer = { ok: true; json: string } | { ok: false; code: string; message?: string };
const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  MAILBOX: { fetch(u: string): Promise<Response> };
  ACCOUNTS_STUB: {
    failNextStates(id: string, n: number): Promise<void>;
    unconfirm(id: string): Promise<void>;
  };
  PLATFORM_DB: {
    prepare(sql: string): {
      bind(...v: unknown[]): { run(): Promise<unknown>; first<T>(): Promise<T | null> };
    };
  };
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: {
    idFromName(n: string): unknown;
    get(id: unknown): {
      query(storeId: string, q: unknown[]): Promise<DoAnswer>;
      moneyOp(storeId: string, op: string, argsJson: string): Promise<DoAnswer>;
    };
  };
  JOBS_WORKFLOW: { create(i: { id: string; params: unknown }): Promise<unknown> };
};

const BASE = 'https://api.ebda.app/api/v1';
let ip = 0;
let session = 0;
let shops = 0;
const api = (path: string, init: { method?: string; headers?: object; body?: unknown } = {}) =>
  e.API.fetch(`${BASE}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      'cf-connecting-ip': `10.91.0.${++ip % 250}`,
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
async function ok(res: Response): Promise<any> {
  const text = await res.text();
  expect(res.status, text).toBeLessThan(300);
  return JSON.parse(text).data;
}

interface Shop {
  id: string;
  owner: string;
  to: string;
  auth: { authorization: string };
  productId: string;
}
interface Order {
  id: string;
  orderNumber: string;
  total: number;
  ms: number;
}
interface Mail {
  to: string;
  subject: string;
  html: string;
}

const DELIVERY = 5000;
const CAIRO = EGYPT_GOVERNORATES.find(g => g.en === 'Cairo')!;

/** What every new shop has, whoever made it: closed, "Email me every new order" on, its shoppers' accounts in its own object. */
async function isNew(
  id: string,
  store: { status: string; settings: Record<string, unknown> }
): Promise<void> {
  const marker = await e.PLATFORM_DB.prepare('SELECT value FROM system_settings WHERE key = ?1')
    .bind(`customer_auth_cutover.${id}`)
    .first<{ value: string }>();
  expect({
    status: store.status,
    mail: store.settings.emailMeNewOrders,
    shopperAccounts: JSON.parse(marker?.value ?? '{}').on,
  }).toEqual({ status: 'inactive', mail: true, shopperAccounts: true });
}

/** A shop exactly as a new merchant makes it: the onboarding routes, no settings written by the test. */
async function newShop(name: string, language: 'ar' | 'en' = 'ar'): Promise<Shop> {
  const owner = `mailowner-${name}`;
  const to = `${owner}@owners.example.com`;
  const token = async (stores: Array<{ id: string; role: string }>) => ({
    authorization: `Bearer ${await identityAccessToken({ sub: owner, email: to, stores })}`,
  });
  const made = await ok(
    await api('/onboarding/store', {
      method: 'POST',
      headers: await token([]),
      body: { name: `Shop ${name}`, slug: `nom-shop-${++shops}`, language },
    })
  );
  const id = made.store.id as string;
  const auth = await token([{ id, role: 'owner' }]);
  const put = async (method: string, path: string, body?: unknown) =>
    ok(await api(path, { method, headers: auth, body }));
  await put('PUT', `/onboarding/stores/${id}/payment-methods`, {
    cod: true,
    instapay: { enabled: true, handle: 'shop@instapay' },
  });
  await put('POST', `/stores/${id}/billing/payment-method`, { method: 'instapay' });
  const p = await put('POST', `/stores/${id}/products`, {
    name: 'Linen dress',
    price: 125050,
    status: 'active',
    inventory: 50,
  });
  await isNew(id, (await put('GET', `/stores/${id}`)).store);
  await put('PUT', `/onboarding/stores/${id}/delivery`, { mode: 'one_price', feeMinor: DELIVERY });
  await put('POST', `/onboarding/stores/${id}/go-live`);
  return { id, owner, to, auth, productId: p.id ?? p.product.id };
}

/** A shopper's checkout: cart, order, payment choice. `ms` = how long the two answers took together. */
async function buy(
  shop: Shop,
  method: 'cod' | 'instapay',
  opts: {
    quantity?: number;
    customer?: string;
    locale?: string;
    noStart?: boolean;
    email?: string;
  } = {}
): Promise<Order> {
  const headers: Record<string, string> = {
    'x-store-id': shop.id,
    'x-session-id': `sess-nom-${++session}`,
  };
  if (opts.customer) {
    await authState(`user:tv:${opts.customer}`, [['set', `user:tv:${opts.customer}`, '0', {}]]);
    headers.authorization = `Bearer ${await accessToken({
      userId: opts.customer,
      jti: `j-${opts.customer}`,
      role: 'customer',
      storeId: shop.id,
    } as never)}`;
  }
  await ok(
    await api('/public/cart/items', {
      method: 'POST',
      headers,
      body: { productId: shop.productId, quantity: opts.quantity ?? 1 },
    })
  );
  const t0 = Date.now();
  const placed = await ok(
    await api('/public/orders', {
      method: 'POST',
      headers,
      body: {
        paymentMethod: method,
        ...(opts.locale ? { locale: opts.locale } : {}),
        shippingAddress: {
          firstName: 'Nour',
          lastName: 'Buyer',
          ...(opts.email ? { email: opts.email } : {}),
          address1: '1 Test St',
          city: 'Cairo',
          governorate: CAIRO.en,
          area: CAIRO.areas[0]!.en,
          phone: `+2010000${String(10000 + session)}`,
          country: 'EG',
        },
      },
    })
  );
  const id = (placed.order?.id ?? placed.id) as string;
  // noStart: an InstaPay order stops here, before the request that starts its mail
  if (!opts.noStart)
    await ok(
      await api('/payments/create', {
        method: 'POST',
        headers,
        body: { orderId: id, provider: method },
      })
    );
  const ms = Date.now() - t0;
  const a = await e.STORE_DO.get(e.STORE_DO.idFromName(shop.id)).query(shop.id, [
    { model: 'Order', op: 'findMany', args: { where: { id, storeId: shop.id } } },
  ]);
  if (!a.ok) throw new Error(a.code);
  const row = (JSON.parse(a.json) as Order[][])[0][0];
  return { id, orderNumber: row.orderNumber, total: row.total, ms };
}

const box = async (to: string): Promise<{ mails: Mail[]; tries: number[] }> =>
  (await e.MAILBOX.fetch(`https://mailbox.test/?to=${encodeURIComponent(to)}`)).json();
/** The mails about this order in one owner's mailbox. */
const about = async (shop: Shop, o: Order) =>
  (await box(shop.to)).mails.filter(
    m => m.subject.includes(o.orderNumber) && m.html.includes(o.id)
  );
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function mailFor(shop: Shop, o: Order, ms = 20_000): Promise<Mail> {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(200)) {
    const m = await about(shop, o);
    if (m.length) return m[0];
  }
  throw new Error(`no mail to ${shop.to} about ${o.orderNumber}`);
}
const link = (shop: Shop, o: Order) =>
  `href="http://localhost:3001/stores/${shop.id}/orders/${o.id}"`;
/** 250100 -> "2,501", 125050 -> "1,250.50": a whole amount has no decimals in a mail. */
const pounds = (minor: number) =>
  (minor / 100).toLocaleString('en-US', { minimumFractionDigits: minor % 100 ? 2 : 0 });

describe('the owner gets one mail for every new order', () => {
  let a: Shop;
  let b: Shop;

  beforeAll(async () => {
    await applyD1Migrations(e.PLATFORM_DB as never, e.TEST_PLATFORM_MIGRATIONS as never);
    const keys = 'billing access platform inbox ai-usage analytics payments ops audit';
    for (const k of keys.split(' ').map(x => `platform_cutover.${x}`))
      await e.PLATFORM_DB.prepare(
        'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')'
      )
        .bind(`nom-${k}`, k)
        .run();
    for (const p of DEFAULT_PLAN_SEEDS)
      await e.PLATFORM_DB.prepare(
        'INSERT OR IGNORE INTO plans (id, code, name_en, name_ar, feature_tier, limits, price_monthly_minor, price_yearly_minor) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 49900, 499000)'
      )
        .bind(`plan-${p.code}`, p.code, p.nameEn, p.nameAr, p.featureTier, JSON.stringify(p.limits))
        .run();
    a = await newShop('a');
    b = await newShop('b', 'en');
  }, 120_000);

  it('cash, guest: right owner, number, amount and link; the shop language, not the shopper language', async () => {
    const o = await buy(a, 'cod', { quantity: 2, locale: 'en' });
    const m = await mailFor(a, o);
    expect(o.total).toBe(250100 + DELIVERY);
    expect(m.subject).toContain('طلب جديد رقم');
    expect(m.subject).toContain(`بقيمة ${pounds(o.total)}`);
    expect(m.html).toContain(link(a, o));
    expect(m.html).not.toContain('Nour');
  }, 60_000);

  it('cash, signed-in shopper', async () => {
    const o = await buy(a, 'cod', { customer: 'cust-nom-1' });
    expect((await mailFor(a, o)).html).toContain(link(a, o));
  }, 60_000);

  it('two shops: each owner only gets the orders of their own shop', async () => {
    const [oa, ob] = [await buy(a, 'cod'), await buy(b, 'cod', { quantity: 3, locale: 'ar' })];
    await mailFor(a, oa);
    const mb = await mailFor(b, ob);
    expect(mb.subject).toContain(`New order ${ob.orderNumber}`);
    expect(mb.subject).toContain(pounds(ob.total));
    expect(mb.html).toContain(link(b, ob));
    expect((await box(a.to)).mails.some(m => m.html.includes(b.id))).toBe(false);
    expect((await box(b.to)).mails.some(m => m.html.includes(a.id))).toBe(false);
  }, 60_000);

  it.each([
    ['guest', undefined],
    ['signed-in shopper', 'cust-nom-2'],
  ])(
    'InstaPay, %s: mailed when placed as not paid yet, and not again when the owner confirms the transfer',
    async (_who, customer) => {
      const o = await buy(b, 'instapay', { customer });
      const m = await mailFor(b, o);
      expect(m.subject).toContain('waiting for payment');
      expect(m.html).toContain('not confirmed yet');
      expect(m.html).toContain(link(b, o));
      await ok(
        await api(`/stores/${b.id}/orders/${o.id}/confirm-instapay`, {
          method: 'POST',
          headers: b.auth,
          body: {},
        })
      );
      await sleep(5000);
      expect(await about(b, o)).toHaveLength(1);
    },
    60_000
  );

  it('cash: marking the order paid starts the same event again, the owner still has one mail', async () => {
    const o = await buy(a, 'cod');
    await mailFor(a, o);
    await ok(
      await api(`/stores/${a.id}/orders/${o.id}/mark-paid`, {
        method: 'POST',
        headers: a.auth,
        body: {},
      })
    );
    await sleep(5000);
    expect(await about(a, o)).toHaveLength(1);
  }, 60_000);

  it('an InstaPay order is mailed when placed also when the invoice address is the owner address (the invoice comes only after payment)', async () => {
    const shop = await newShop('invoice');
    await setting(shop, { orderInvoiceEmail: shop.to });
    const o = await buy(shop, 'instapay');
    expect((await mailFor(shop, o)).subject).toContain('مستني الدفع');
  }, 90_000);

  it('the sending breaks off before the mail is in the queue: the order stands and the mail still comes, once', async () => {
    const shop = await newShop('broken-off');
    await e.ACCOUNTS_STUB.failNextStates(shop.owner, 1);
    const o = await buy(shop, 'cod');
    await mailFor(shop, o, 45_000);
    expect(await about(shop, o)).toHaveLength(1);
  }, 120_000);

  it.each(['cod', 'instapay'] as const)(
    '%s: a provider that fails: the order is taken, the queue tries again, one mail',
    async method => {
      const shop = await newShop(`failonce-${method}`);
      const o = await buy(shop, method);
      await mailFor(shop, o, 30_000);
      expect(await about(shop, o)).toHaveLength(1);
      expect((await box(shop.to)).tries).toContain(2);
    },
    90_000
  );

  it('a provider that stays down: the order is taken, the mail waits on the list an operator can send again', async () => {
    const shop = await newShop('dead');
    const o = await buy(shop, 'cod');
    // the new-order mail only: this shop's first order also starts the first-order mail (a workflow now), parked the same way.
    // Wait for THIS mail: the queue retry delays are jittered, so the two mails park in either order.
    const newOrderMail = (parked: string[]) =>
      parked
        .map(x => JSON.parse(x))
        .filter(x => x.options.subject.includes(o.orderNumber) && x.options.html.includes(o.id));
    let parked: string[] = [];
    for (let i = 0; i < 150 && newOrderMail(parked).length === 0; i++) {
      await sleep(200);
      parked = (
        await authState('email:failed', [['lrange', 'email:failed', 0, -1]])
      )[0] as string[];
    }
    const mine = newOrderMail(parked);
    expect(mine).toHaveLength(1);
    expect(mine[0].options.to).toBe(shop.to);
  }, 90_000);

  it('the start of the mail was lost: the hourly check of the shop sends it, and a second check sends nothing more', async () => {
    const shop = await newShop('lost-start');
    const o = await buyWithoutStart(shop);
    expect(await about(shop, o)).toHaveLength(0);
    await hourlyCheck(shop, 1);
    await mailFor(shop, o);
    await hourlyCheck(shop, 2);
    await sleep(5000);
    expect(await about(shop, o)).toHaveLength(1);
  }, 90_000);

  it('a shop from before this mail existed: switching it on never mails the orders that were already there, only the next ones', async () => {
    const shop = await newShop('older-shop');
    await setting(shop, { emailMeNewOrders: false });
    // no run ever started for this order, as for every order placed before the deploy
    const old = await buyWithoutStart(shop);
    await setting(shop, { emailMeNewOrders: true });
    const next = await buyWithoutStart(shop);
    await hourlyCheck(shop, 1);
    await mailFor(shop, next);
    await hourlyCheck(shop, 2);
    await sleep(5000);
    expect(await about(shop, old)).toHaveLength(0);
    expect(await about(shop, next)).toHaveLength(1);
  }, 90_000);

  it('an owner address that is not confirmed gets nothing, the order is taken', async () => {
    const shop = await newShop('not-confirmed');
    await mailFor(shop, await buy(shop, 'cod'));
    await e.ACCOUNTS_STUB.unconfirm(shop.owner);
    const o = await buy(shop, 'cod');
    await sleep(5000);
    expect(await about(shop, o)).toHaveLength(0);
  }, 90_000);

  it('a shop made by the super admin: the mail is on, and both answers say the owner has not confirmed the address', async () => {
    const owner = 'mailowner-made-by-admin';
    await e.ACCOUNTS_STUB.unconfirm(owner);
    const headers = {
      authorization: `Bearer ${await identityAccessToken({ sub: 'super-nom', stores: [], pa: 'super_admin' })}`,
    };
    const made = await ok(
      await api('/admin/stores', {
        method: 'POST',
        headers,
        body: {
          storeName: 'Made by admin',
          storeSlug: 'nom-by-admin',
          ownerEmail: `${owner}@owners.example.com`,
          ownerName: 'New Owner',
        },
      })
    );
    expect(made.owner).toMatchObject({ id: owner, emailVerified: false });
    const { store } = await ok(await api(`/stores/${made.store.id}`, { headers }));
    await isNew(made.store.id, store);
    expect(store.owner.emailVerified).toBe(false);
  }, 60_000);

  it('a shop made with POST /stores, with settings of its own: the mail is on', async () => {
    const sub = 'mailowner-post-stores';
    const token = async (stores: Array<{ id: string; role: string }>) => ({
      authorization: `Bearer ${await identityAccessToken({ sub, email: `${sub}@owners.example.com`, stores })}`,
    });
    const made = await ok(
      await api('/stores', {
        method: 'POST',
        headers: await token([]),
        body: { name: 'Posted', slug: 'nom-posted', settings: { defaultLanguage: 'en' } },
      })
    );
    const id = (made.store ?? made).id as string;
    const { store } = await ok(
      await api(`/stores/${id}`, { headers: await token([{ id, role: 'owner' }]) })
    );
    await isNew(id, store);
    expect(store.settings.defaultLanguage).toBe('en');
    expect(store.owner.emailVerified).toBe(true);
  }, 60_000);

  it('plan overdue: orders and mails go on; plan ended: the shop takes no order, so there is none to miss', async () => {
    const plan = async (name: string, status: string) => {
      const shop = await newShop(name);
      await e.PLATFORM_DB.prepare('UPDATE store_subscriptions SET status = ?2 WHERE store_id = ?1')
        .bind(shop.id, status)
        .run();
      return shop;
    };
    const overdue = await plan('overdue', 'past_due');
    await mailFor(overdue, await buy(overdue, 'cod'));
    const ended = await plan('ended', 'canceled');
    await expect(buy(ended, 'cod')).rejects.toThrow('SUBSCRIPTION_REQUIRED');
    expect((await box(ended.to)).mails.filter(m => m.subject.includes('ORD-'))).toHaveLength(0);
  }, 90_000);

  it('switch off: no mail; on again: mail for the next order only', async () => {
    const shop = await newShop('switch');
    await setting(shop, { emailMeNewOrders: false });
    const off = await buy(shop, 'cod');
    const offInsta = await buy(shop, 'instapay');
    await setting(shop, { emailMeNewOrders: true });
    const on = await buy(shop, 'cod');
    await mailFor(shop, on);
    await sleep(3000);
    expect(await about(shop, off)).toHaveLength(0);
    expect(await about(shop, offInsta)).toHaveLength(0);
  }, 90_000);

  describe('the shopper gets "payment received" once for every paid order (PAID-MAIL-ONCE-1222)', () => {
    let shop: Shop;
    beforeAll(async () => {
      shop = await newShop('paid-mail');
    }, 120_000);

    it('cash: none while unpaid, also at Confirmed; one once marked paid; none again for the same event', async () => {
      // the test's mail provider keeps mail for this domain only; any other send fails, is retried and dead-lettered
      const to = 'paid-mail-cod@owners.example.com';
      const o = await buy(shop, 'cod', { email: to });
      await ok(
        await api(`/stores/${shop.id}/orders/${o.id}/status`, {
          method: 'PUT',
          headers: shop.auth,
          body: { status: 'confirmed' },
        })
      );
      // the order's own confirmation has arrived, so the zero below is not just a queue that has not moved
      for (const t0 = Date.now(); Date.now() - t0 < 30_000; await sleep(200))
        if ((await box(to)).mails.some(m => m.subject.includes(o.orderNumber))) break;
      await sleep(3000);
      expect((await box(to)).mails.some(m => m.subject.includes(o.orderNumber))).toBe(true);
      expect(await paidMails(to, o)).toHaveLength(0);
      await ok(
        await api(`/stores/${shop.id}/orders/${o.id}/mark-paid`, {
          method: 'POST',
          headers: shop.auth,
          body: {},
        })
      );
      await onePaidMail(to, o);
      await announceAgain(shop, o);
      await sleep(3000);
      expect(await paidMails(to, o)).toHaveLength(1);
    }, 120_000);

    it('InstaPay: none before the transfer is confirmed, one after', async () => {
      const to = 'paid-mail-instapay@owners.example.com';
      const o = await buy(shop, 'instapay', { email: to });
      await sleep(5000);
      expect(await paidMails(to, o)).toHaveLength(0);
      await ok(
        await api(`/stores/${shop.id}/orders/${o.id}/confirm-instapay`, {
          method: 'POST',
          headers: shop.auth,
          body: {},
        })
      );
      await onePaidMail(to, o);
    }, 120_000);
  });

  // last: the hanging send holds the test's one mail consumer
  it.each(['cod', 'instapay'] as const)(
    '%s: a provider that hangs: the shopper has the answer long before, and the mail comes afterwards',
    async method => {
      const shop = await newShop(`hang-${method}`);
      const o = await buy(shop, method);
      expect(o.ms).toBeLessThan(10_000);
      expect(await about(shop, o)).toHaveLength(0);
      await mailFor(shop, o, 60_000);
      expect(await about(shop, o)).toHaveLength(1);
    },
    120_000
  );
});

/** An InstaPay order written as the API writes it, but the event that starts its mail was never sent: for the hourly check. */
async function buyWithoutStart(shop: Shop): Promise<Order> {
  const o = await buy(shop, 'instapay', { noStart: true });
  const wrote = await e.STORE_DO.get(e.STORE_DO.idFromName(shop.id)).moneyOp(
    shop.id,
    'instapayInitiate',
    JSON.stringify({ orderId: o.id, expiresAt: Date.now() + 86_400_000, metadata: {} })
  );
  expect(wrote.ok, JSON.stringify(wrote)).toBe(true);
  await sleep(1500); // older than STUCK_ORDER_NOTIFY_MINUTES of vitest.workers.config.mts
  return o;
}

const hourlyCheck = (shop: Shop, n: number) =>
  e.JOBS_WORKFLOW.create({
    id: `nom-check-${n}-${shop.id}`,
    params: {
      fn: 'order-created-stuck-sweep',
      event: {
        name: 'inngest/scheduled.timer',
        id: `nom-check-${n}`,
        data: { alarm: true, storeId: shop.id },
      },
    },
  });

/** The settings save of the admin (PUT /stores/:id, merged on the server). */
async function setting(shop: Shop, settings: Record<string, unknown>): Promise<void> {
  await ok(
    await api(`/stores/${shop.id}`, { method: 'PUT', headers: shop.auth, body: { settings } })
  );
}

/** The shopper's "payment received" mails about this order (PAID-MAIL-ONCE-1222). */
const paidMails = async (to: string, o: Order) =>
  (await box(to)).mails.filter(
    m => m.subject.includes(o.orderNumber) && /الدفع وصلنا|Payment Received/.test(m.subject)
  );
async function onePaidMail(to: string, o: Order): Promise<void> {
  for (const t0 = Date.now(); Date.now() - t0 < 30_000; await sleep(200))
    if ((await paidMails(to, o)).length) break;
  await sleep(3000);
  expect(await paidMails(to, o)).toHaveLength(1);
}
/** Delivers `order/created` for the order once more, to every job that listens. */
async function announceAgain(shop: Shop, o: Order): Promise<void> {
  const res = await e.API.fetch('https://api.ebda.app/__dev/run-event', {
    method: 'POST',
    body: JSON.stringify({
      name: 'order/created',
      data: { orderId: o.id, storeId: shop.id, paymentMethod: 'cod' },
    }),
  });
  const text = await res.text();
  expect(res.status, text).toBe(200);
  const jobs = JSON.parse(text).jobs as Array<{ id: string; ok: boolean }>;
  expect(
    jobs.find(j => j.id === 'order-created-fanout'),
    text
  ).toEqual({ id: 'order-created-fanout', ok: true });
}
