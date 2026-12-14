/// <reference types="@cloudflare/vitest-pool-workers/types" />
/**
 * The setup, trial-end and first-order mails to the owner, on the built Worker: shops made by the onboarding routes (data in the
 * Durable Object, the owner's account only in the identity service). Every one of them used to be recorded as skipped
 * (`store_not_active`), because the owner's status was asked from the store record, which does not have it.
 * The job bodies run through `/__dev/run-event` (waits are skipped there), the daily billing run as its real Workflow. The mail
 * provider is a stand-in (vitest.workers.config.mts `mailbox`), so no mail can leave.
 *
 * Run: npm run -w apps/api cf:dry-run && npx vitest run --config vitest.workers.config.mts workers-test/owner-lifecycle-mails.test.ts
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { introspectWorkflow, introspectWorkflowInstance } from 'cloudflare:test';
import { identityAccessToken } from './helpers';
import { bootstrapMerchant, call, seedPlatform, type Merchant } from './merchant-fixture';

const e = env as unknown as {
  API: { fetch(u: string, i?: RequestInit): Promise<Response> };
  JOBS_WORKFLOW: { create(i: { id: string; params: unknown }): Promise<unknown> };
  PLATFORM_DB: {
    prepare(sql: string): {
      bind(...v: unknown[]): { run(): Promise<unknown>; all<T>(): Promise<{ results: T[] }> };
    };
  };
};

/** The jobs Workflow binding as the test pool's introspection wants it. */
const workflow = () => e.JOBS_WORKFLOW as unknown as Workflow;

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
async function log(m: Pick<Merchant, 'storeId'>): Promise<Record<string, string>> {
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

/** Runs the series with the event that the route which opened this shop really sent (exactly one). */
async function wentLive(m: Pick<Merchant, 'storeId'>): Promise<void> {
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
    for (const k of ['platform_cutover.inbox', 'platform_cutover.payments'])
      await e.PLATFORM_DB.prepare(
        'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, \'{"on":true}\')'
      )
        .bind(`life-${k}`, k)
        .run();
  }, 120_000);

  // a shop opens only with a delivery price, and this owner chose InstaPay too: payment_shipping finds both done
  const SETUP = {
    add_products: 'sent',
    payment_shipping: 'skipped payment_and_shipping_done',
    test_order: 'sent',
    share_link: 'sent',
  };

  it('a shop that its owner opens gets the setup mails', async () => {
    const m = await bootstrapMerchant('lifeseries');
    await wentLive(m);
    expect(await log(m)).toEqual(SETUP);
  }, 120_000);

  it('a shop that a super admin makes and opens gets them too, though it has no trial', async () => {
    const token = await identityAccessToken({ sub: 'super-life', stores: [], pa: 'super_admin' });
    const made = await call('/admin/stores', {
      method: 'POST',
      token,
      body: {
        storeName: 'Made by admin',
        storeSlug: 'life-by-admin',
        ownerEmail: 'lifeowner-by-admin@owners.example.com',
        ownerName: 'New Owner',
      },
    });
    expect(made.status, made.text).toBeLessThan(300);
    const m = { storeId: made.json.data.store.id as string };
    const zone = await call(`/stores/${m.storeId}/shipping`, {
      method: 'POST',
      token,
      body: { name: 'Egypt', areas: ['Egypt', 'Cairo'], deliveryFee: 0 },
    });
    expect(zone.status, zone.text).toBe(201);
    const opened = await call(`/stores/${m.storeId}/status`, {
      method: 'PATCH',
      token,
      body: { status: 'active' },
    });
    expect(opened.status, opened.text).toBe(200);
    await wentLive(m);
    // only the cash method that every shop starts with: nobody decided how shoppers pay, so that mail is sent
    const setup = { ...SETUP, payment_shipping: 'sent' };
    expect(await log(m)).toEqual(setup);
    // and its first customer order is announced, like in a shop that signed up itself
    const shop = { ...m, token } as Merchant;
    await created(shop, await order(shop, await product(shop), 'buyer-by-admin@example.com'));
    expect(await log(m)).toEqual({ ...setup, first_order: 'sent' });
  }, 120_000);

  it('the daily run sends the trial mail 4 days before the end, also to a shop that never opened, and once', async () => {
    const open = await bootstrapMerchant('lifetrialopen');
    const closed = await bootstrapMerchant('lifetrialclosed', { live: false });
    const later = await bootstrapMerchant('lifetriallater', { live: false });
    const endsIn = (m: Merchant, days: number) =>
      e.PLATFORM_DB.prepare('UPDATE store_subscriptions SET trial_ends_at = ?2 WHERE store_id = ?1')
        .bind(m.storeId, Date.now() + days * 86_400_000)
        .run();
    await endsIn(open, 3.5);
    await endsIn(closed, 3.5);
    await endsIn(later, 5);
    for (const day of [1, 2]) {
      await e.JOBS_WORKFLOW.create({
        id: `life-daily-${day}`,
        params: {
          fn: 'billing-renewal-daily',
          event: { name: 'inngest/scheduled.timer', id: `life-daily-${day}`, data: {} },
        },
      });
      for (let i = 0; i < 100 && !(await log(closed)).trial_recap; i++)
        await new Promise(r => setTimeout(r, 200));
      await new Promise(r => setTimeout(r, 2000));
      expect(await log(open)).toEqual({ trial_recap: 'sent' });
      expect(await log(closed)).toEqual({ trial_recap: 'sent' });
      expect(await log(later)).toEqual({});
    }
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

  it('first order: a cancelled cash order before it counts', async () => {
    const m = await bootstrapMerchant('lifecancelled');
    // the real order now starts the job for real: this test is about a first order whose job did not run
    await using noJob = await introspectWorkflow(workflow());
    await noJob.modifyAll(async w => {
      await w.mockStepResult({ name: 'first-order' }, { status: 'ignored', reason: 'job_not_run' });
    });
    const p = await product(m);
    const first = await order(m, p, 'first@example.com'); // its job never ran
    // the checkout's second call: it writes the payment row that marks a cash order
    const pay = await call('/payments/create', {
      method: 'POST',
      headers: { 'x-store-id': m.storeId, 'x-session-id': `sess-life-${session}` },
      body: { orderId: first, provider: 'cod' },
    });
    expect(pay.status, pay.text).toBe(200);
    const cancelled = await call(`/stores/${m.storeId}/orders/${first}/status`, {
      method: 'PUT',
      token: m.token,
      body: { status: 'cancelled' },
    });
    expect(cancelled.status, cancelled.text).toBe(200);
    await created(m, await order(m, p, 'second@example.com'));
    expect(await log(m)).toEqual({});
  }, 120_000);

  it('a shop whose plan ended is not told to try an order or to share its link', async () => {
    const m = await bootstrapMerchant('lifeended');
    await e.PLATFORM_DB.prepare(
      "UPDATE store_subscriptions SET status = 'canceled' WHERE store_id = ?1"
    )
      .bind(m.storeId)
      .run();
    await wentLive(m);
    expect(await log(m)).toEqual({
      ...SETUP,
      test_order: 'skipped orders_closed',
      share_link: 'skipped orders_closed',
    });
  }, 120_000);

  it('the platform switch: a super admin stops the series for all shops, and nothing is sent afterwards', async () => {
    const m = await bootstrapMerchant('lifeswitch');
    const token = await identityAccessToken({ sub: 'super-life', stores: [], pa: 'super_admin' });
    const turn = (enabled: boolean, as = token) =>
      call('/admin/owner-mails', { method: 'PUT', token: as, body: { enabled } });
    // the route is for a super admin only: a shop owner and a visitor are refused, for reading and for writing
    expect((await turn(false, m.token)).status).toBe(403);
    expect((await call('/admin/owner-mails', { token: m.token })).status).toBe(403);
    expect((await call('/admin/owner-mails')).status).toBe(401);
    expect(
      (await call('/admin/owner-mails', { method: 'PUT', body: { enabled: false } })).status
    ).toBe(401);
    const on = await call('/admin/owner-mails', { token });
    expect(on.json.data, on.text).toEqual({ enabled: true });
    const off = await turn(false);
    try {
      expect(off.status, off.text).toBe(200);
      const firstOrder = await order(m, await product(m), 'buyer-switch@example.com');
      await created(m, firstOrder);
      expect(await log(m)).toEqual({ first_order: 'skipped series_off' });
      expect((await turn(true)).status).toBe(200);
      await created(m, firstOrder);
      expect(await log(m)).toEqual({ first_order: 'skipped series_off' });
    } finally {
      await turn(true);
    }
    const { results } = await e.PLATFORM_DB.prepare(
      'SELECT count(*) AS n FROM platform_audit_log WHERE action = ?1'
    )
      .bind('owner_mails.updated')
      .all<{ n: number }>();
    expect(results[0]!.n).toBeGreaterThanOrEqual(2);
  }, 120_000);

  // The first-order job as the platform really runs it: started by the real order, as the Workflow the job map names, with the
  // real steps. A queue message cannot wait (step.sleep throws there), so a job that asks again later must be mapped as a workflow.
  const SWITCH_ROW = (value: string) =>
    e.PLATFORM_DB.prepare(
      'INSERT OR REPLACE INTO system_settings (id, key, value) VALUES (?1, ?2, ?3)'
    ).bind('life-switch-row', 'lifecycle.owner_mails', value);
  const repairSwitch = () =>
    e.PLATFORM_DB.prepare('DELETE FROM system_settings WHERE key = ?1')
      .bind('lifecycle.owner_mails')
      .run();

  it('first order: the real order starts the job as a workflow; one that has to wait asks again and sends once', async () => {
    const m = await bootstrapMerchant('lifewaitsend');
    const p = await product(m);
    await using runs = await introspectWorkflow(workflow());
    await runs.modifyAll(async w => {
      // the first look finds the switch unreadable; the 3-hour wait is skipped, the second look is the real one
      await w.mockStepResult({ name: 'first-order' }, { status: 'later' });
      await w.disableSleeps([{ name: 'first-order-wait-1' }]);
    });
    await order(m, p, 'buyer-wait@example.com');
    for (let i = 0; i < 150 && !(await log(m)).first_order; i++)
      await new Promise(r => setTimeout(r, 200));
    expect(await log(m)).toEqual({ first_order: 'sent' });
  }, 120_000);

  it('first order: while the switch cannot be read, nothing is sent or written, the job waits and asks again', async () => {
    const m = await bootstrapMerchant('lifewaitbroken');
    const p = await product(m);
    await using runs = await introspectWorkflow(workflow());
    await runs.modifyAll(async w => {
      await w.disableSleeps([{ name: 'first-order-wait-1' }]);
    });
    await SWITCH_ROW('{"enabled":"maybe"}').run();
    try {
      await order(m, p, 'buyer-broken@example.com');
      // the order's own jobs start after the answer; the first-order job is the one that reaches its second look
      let instances = await runs.get();
      for (let i = 0; i < 50 && instances.length === 0; i++) {
        await new Promise(r => setTimeout(r, 200));
        instances = await runs.get();
      }
      expect(instances.length).toBeGreaterThan(0);
      const second = instances.map(inst =>
        inst.waitForStepResult({ name: 'first-order-again-1' }).catch(() => 'no such step')
      );
      const timeout = new Promise<string>(r => setTimeout(() => r('timeout'), 20_000));
      const reached = await Promise.race([
        Promise.any(second.map(x => x.then(v => (v === 'no such step' ? Promise.reject(v) : v)))),
        timeout,
      ]);
      // asked again after the wait, still could not read the switch: nothing sent, nothing recorded, still waiting
      expect(reached).toEqual({ status: 'later' });
      expect(await log(m)).toEqual({});
    } finally {
      await repairSwitch();
    }
  }, 120_000);

  it('a shop from before: a mail that was skipped stays skipped, and a later order is never called the first', async () => {
    const m = await bootstrapMerchant('lifeolder');
    // the real order now starts the job for real: this test is about a first order whose job did not run
    await using noJob = await introspectWorkflow(workflow());
    await noJob.modifyAll(async w => {
      await w.mockStepResult({ name: 'first-order' }, { status: 'ignored', reason: 'job_not_run' });
    });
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
