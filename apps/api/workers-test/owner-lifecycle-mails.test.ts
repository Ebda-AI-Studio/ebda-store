/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * The setup, trial-end and first-order mails to the owner, on the built Worker: shops made by the onboarding routes (data in the
 * Durable Object, the owner's account only in the identity service). Every one of them used to be recorded as skipped
 * (`store_not_active`), because the owner's status was asked from the store record, which does not have it.
 * The job bodies run through `/__dev/run-event` (waits are skipped there); the address is `.invalid`, so no mail can leave.
 *
 * Run: npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/owner-lifecycle-mails.test.ts
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { bootstrapMerchant, call, seedPlatform, type Merchant } from './merchant-fixture';

const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  PLATFORM_DB: {
    prepare(sql: string): {
      bind(...v: unknown[]): { run(): Promise<unknown>; all<T>(): Promise<{ results: T[] }> };
    };
  };
};

async function runEvent(name: string, data: Record<string, unknown>, job: string): Promise<void> {
  const res = await e.API.fetch('https://api.ebda.app/__dev/run-event', {
    method: 'POST',
    body: JSON.stringify({ name, data }),
  });
  const text = await res.text();
  expect(res.status, text).toBe(200);
  const jobs = JSON.parse(text).jobs as Array<{ id: string; ok: boolean }>;
  expect(
    jobs.find(j => j.id === job),
    text
  ).toEqual({ id: job, ok: true });
}

/** kind -> "status reason" of one shop's log. */
async function log(m: Merchant): Promise<Record<string, string>> {
  const { results } = await e.PLATFORM_DB.prepare(
    'SELECT kind, status, reason FROM store_lifecycle_emails WHERE store_id = ?1'
  )
    .bind(m.storeId)
    .all<{ kind: string; status: string; reason: string | null }>();
  return Object.fromEntries(
    results.map(r => [r.kind, [r.status, r.reason ?? ''].join(' ').trim()])
  );
}

let session = 0;
async function order(m: Merchant, productId: string, email: string): Promise<string> {
  const headers = { 'x-store-id': m.storeId, 'x-session-id': `sess-life-${++session}` };
  const cart = await call('/public/cart/items', {
    method: 'POST',
    headers,
    body: { productId, quantity: 1 },
  });
  expect(cart.status, cart.text).toBeLessThan(300);
  const placed = await call('/public/orders', {
    method: 'POST',
    headers,
    body: {
      paymentMethod: 'cod',
      shippingAddress: {
        firstName: 'Nour',
        lastName: 'Buyer',
        email,
        address1: '1 Test St',
        city: 'Cairo',
        phone: `+2010000${String(20000 + session)}`,
        country: 'EG',
      },
    },
  });
  expect(placed.status, placed.text).toBeLessThan(300);
  return placed.json.data.order?.id ?? placed.json.data.id;
}
async function product(m: Merchant): Promise<string> {
  const p = await call(`/stores/${m.storeId}/products`, {
    method: 'POST',
    token: m.token,
    body: { name: 'Linen dress', price: 125050, status: 'active', inventory: 50 },
  });
  expect(p.status, p.text).toBeLessThan(300);
  return p.json.data.id ?? p.json.data.product.id;
}
const created = (m: Merchant, orderId: string) =>
  runEvent(
    'order/created',
    { orderId, storeId: m.storeId, paymentMethod: 'cod' },
    'lifecycle-first-order'
  );

/** Runs the series with the event that the go-live route of this shop really sent (exactly one). */
async function wentLive(m: Merchant): Promise<void> {
  await new Promise(r => setTimeout(r, 1500)); // it is sent after the answer
  const res = await e.API.fetch('https://api.ebda.app/__dev/dispatched');
  const { events } = (await res.json()) as {
    events: Array<{ name: string; data: { storeId?: string } | null }>;
  };
  const mine = events.filter(x => x.name === 'store/went-live' && x.data?.storeId === m.storeId);
  expect(mine).toHaveLength(1);
  await runEvent('store/went-live', mine[0]!.data!, 'lifecycle-emails');
}

describe('the owner mails of a shop on its Durable Object', () => {
  beforeAll(async () => {
    await seedPlatform();
    for (const k of [
      'platform_cutover.inbox',
      'platform_cutover.payments',
      'customer_auth_cutover.__all',
    ])
      await e.PLATFORM_DB.prepare(
        'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')'
      )
        .bind(`life-${k}`, k)
        .run();
  }, 120_000);

  it('a live shop with nothing set up gets the setup mails and the trial mail', async () => {
    const m = await bootstrapMerchant('lifeseries');
    await wentLive(m);
    expect(await log(m)).toEqual({
      add_products: 'sent',
      payment_shipping: 'sent',
      test_order: 'sent',
      share_link: 'sent',
      trial_recap: 'sent',
    });
  }, 120_000);

  it('first order: not for the owner trying the shop, sent for the first customer', async () => {
    const m = await bootstrapMerchant('lifefirst');
    const p = await product(m);
    // the address the identity service has for this account (accounts-stub in vitest.workers.config.mts)
    await created(m, await order(m, p, `${m.sub}@exit-test.invalid`));
    expect(await log(m)).toEqual({});
    await created(m, await order(m, p, 'buyer@example.com'));
    expect(await log(m)).toEqual({ first_order: 'sent' });
  }, 120_000);

  it('a shop from before: a mail that was skipped stays skipped, and a later order is never called the first', async () => {
    const m = await bootstrapMerchant('lifeolder');
    const p = await product(m);
    await e.PLATFORM_DB.prepare(
      "INSERT INTO store_lifecycle_emails (id, store_id, kind, status, reason) VALUES (?1, ?2, 'add_products', 'skipped', 'store_not_active')"
    )
      .bind(crypto.randomUUID(), m.storeId)
      .run();
    await order(m, p, 'first@example.com'); // its job never ran
    await created(m, await order(m, p, 'second@example.com'));
    await wentLive(m);
    const after = await log(m);
    expect(after.add_products).toBe('skipped store_not_active');
    expect(after.first_order).toBeUndefined();
  }, 120_000);
});
