import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

// A payment HELD for its amount (a signed message stated short, over or in another currency) stays held when "Refresh payment"
// then asks a gateway whose status answer states no amount. Real StoreDO on workerd, the real confirm service the refresh
// route calls, the real Durable Object payment engine; only the queue client and the alert sink are replaced.
vi.mock('../src/lib/inngest/client', () => ({
  inngest: { send: vi.fn(async () => undefined), createFunction: () => ({}) },
}));
const sendAlert = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../src/services/alerts.service', () => ({ sendAlert }));

import '../src/lib/store-scope-resolver';
import { confirmPaymentFromProviderStatus } from '../src/services/payment-confirm.service';
import { storeMoney } from '../src/lib/repo-factory';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const NOW = Date.now();
const TOTAL = 10_000;

async function shop(id: string) {
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'S', ?1, 'owner', 'do', 'active', ?2, ?2)"
  )
    .bind(id, NOW)
    .run();
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(id));
  await stub.seed({
    store: { id, slug: id, name: id, currency: 'EGP', createdAt: NOW, updatedAt: NOW },
    products: [],
  });
  await runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec(
      `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, currency, shipping_address, billing_address, created_at, updated_at)
       VALUES ('o1', ?, 'ORD-1', 'pending', 'unpaid', ?, ?, 'EGP', '{}', '{}', ?, ?)`,
      id,
      TOTAL,
      TOTAL,
      NOW,
      NOW
    );
    s.storage.sql.exec(
      `INSERT INTO payments (id, order_id, provider, status, amount, currency, transaction_id, metadata, created_at, updated_at)
       VALUES ('p1', 'o1', 'kashier', 'pending', ?, 'EGP', 'tx-1', '{}', ?, ?)`,
      TOTAL,
      NOW,
      NOW
    );
  });
  const read = () =>
    runInDurableObject(stub, (_i, s) => ({
      order: s.storage.sql.exec(`SELECT payment_status AS p FROM orders`).one().p as string,
      payment: s.storage.sql.exec(`SELECT status AS p FROM payments`).one().p as string,
      events: s.storage.sql
        .exec(`SELECT count(*) AS n FROM payment_events WHERE details LIKE '%held_stays_held%'`)
        .one().n as number,
    }));
  return { read };
}

const signed = async (store: string, extra: Record<string, unknown>) => {
  const money = await storeMoney(store);
  return money!.paymentWebhook({
    input: {
      provider: 'kashier',
      eventId: `kashier:tx-1:SUCCESS:${JSON.stringify(extra)}`,
      providerRef: 'tx-1',
      kind: 'payment',
      status: 'completed',
      amount: TOTAL,
      currency: 'EGP',
      ...extra,
    },
    confirmed: { kind: 'payment', status: 'SUCCESS' },
  });
};
// what a gateway that states no amount answers to "Refresh payment" (Kashier without an order amount)
const refresh = (store: string) =>
  confirmPaymentFromProviderStatus({
    payment: {
      id: 'p1',
      status: 'pending',
      provider: 'kashier',
      metadata: {},
      amount: TOTAL,
      currency: 'EGP',
      transactionId: 'tx-1',
    },
    order: { id: 'o1', storeId: store, paymentStatus: 'unpaid', locale: null },
    providerStatus: {
      success: true,
      provider: 'kashier',
      transactionId: 'tx-1',
      invoiceId: 'tx-1',
      status: 'completed',
      amount: 0,
      currency: 'EGP',
    } as never,
    source: 'admin_refresh',
    triggeredByUserId: 'u1',
  });

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never).catch(
    () => undefined
  );
});

describe('a held payment stays held through Refresh payment (Durable Object store)', () => {
  for (const [name, extra] of [
    ['short', { amount: TOTAL - 1000 }],
    ['over', { amount: TOTAL + 1000 }],
    ['another currency', { currency: 'USD' }],
  ] as const) {
    it(`${name}: five refreshes leave the order unpaid, answer unpaid, and record one event`, async () => {
      const store = `held-${name.replace(' ', '-')}`;
      const s = await shop(store);
      expect((await signed(store, extra)).outcome).toBe('held');
      sendAlert.mockClear();
      for (let i = 0; i < 5; i++) {
        const r = await refresh(store);
        expect(r).toMatchObject({ paymentStatus: 'unpaid', statusChanged: false });
      }
      expect(await s.read()).toMatchObject({ order: 'unpaid', payment: 'pending', events: 1 });
      expect(sendAlert).toHaveBeenCalledTimes(1);
      // only a message stating the amount due, in the payment's currency, clears it
      expect((await signed(store, {})).outcome).toBe('applied');
      expect(await s.read()).toMatchObject({ order: 'paid', payment: 'completed' });
    });
  }

  it('no earlier hold: a first refresh without an amount still confirms (unchanged)', async () => {
    const store = 'held-none';
    const s = await shop(store);
    expect(await refresh(store)).toMatchObject({ paymentStatus: 'paid', statusChanged: true });
    expect(await s.read()).toMatchObject({ order: 'paid' });
  });
});
