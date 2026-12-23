import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

// Money that arrives online on an order the shopper moved to cash, or a second time, reaches the MERCHANT: the admin bell
// and an email (PAY-CHECK-BEFORE-RETRY-1222, PAY-CHECK-BROKEN-KEY-1222). Real StoreDO on workerd, the real payment engine,
// the real notifier and its store read; only the queue, the platform alert, the identity service and the two sinks are
// replaced.
vi.mock('../src/lib/inngest/client', () => ({
  inngest: { send: vi.fn(async () => undefined), createFunction: () => ({}) },
}));
vi.mock('../src/services/alerts.service', () => ({ sendAlert: vi.fn(async () => undefined) }));
vi.mock('../src/lib/identity-client', async original => ({
  ...(await original<typeof import('../src/lib/identity-client')>()),
  getAccountState: vi.fn(async () => ({
    status: 'active',
    email: 'owner@example.test',
    emailVerified: true,
  })),
}));

// as the app boots: store reads are routed to the store's Durable Object, and `withStore` opens no Postgres transaction
import '../src/services/platform/router';
import '../src/lib/store-scope-resolver';
import { confirmPaymentFromProviderStatus } from '../src/services/payment-confirm.service';
import { storeMoney } from '../src/lib/repo-factory';
import { EmailService } from '../src/services/email.service';
import { socketService } from '../src/services/socket.service';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const NOW = Date.now();
const TOTAL = 10_000;
// real store ids are UUIDs: `withStore` and the store read route refuse anything else
const CASH = 'a1e00000-0000-4000-8000-000000000001';
const PARCEL = 'a1e00000-0000-4000-8000-000000000002';
const TWICE = 'a1e00000-0000-4000-8000-000000000003';
const CHECKED = 'a1e00000-0000-4000-8000-000000000004';
const AGAIN = 'a1e00000-0000-4000-8000-000000000005';

const mail = vi.spyOn(EmailService, 'sendOnlineOnCash').mockResolvedValue(undefined);
const bell = vi.spyOn(socketService, 'notifyStore').mockImplementation(() => undefined as never);

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
});
beforeEach(() => {
  mail.mockClear();
  bell.mockClear();
});

/** One order with the online attempts `tx-1`… still pending, and the cash row when the shopper moved to cash. */
async function shop(id: string, opts: { cash?: boolean; attempts?: number } = {}) {
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'S', ?1, 'owner', 'do', 'active', ?2, ?2)"
  )
    .bind(id, NOW)
    .run();
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(id));
  await stub.seed({
    store: {
      id,
      slug: id,
      name: id,
      currency: 'EGP',
      ownerId: 'owner',
      createdAt: NOW,
      updatedAt: NOW,
    },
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
    const row = (pid: string, provider: string, status: string, tx: string) =>
      s.storage.sql.exec(
        `INSERT INTO payments (id, order_id, provider, status, amount, currency, transaction_id, metadata, created_at, updated_at)
         VALUES (?, 'o1', ?, ?, ?, 'EGP', ?, '{}', ?, ?)`,
        pid,
        provider,
        status,
        TOTAL,
        tx,
        NOW,
        NOW
      );
    for (let n = 1; n <= (opts.attempts ?? 1); n++) row(`p${n}`, 'kashier', 'pending', `tx-${n}`);
    if (opts.cash) row('cash', 'cod', 'cod_pending', 'cash-1');
  });
}

const paid = async (store: string, n: number) => {
  const money = await storeMoney(store);
  return money!.paymentWebhook({
    input: {
      provider: 'kashier',
      eventId: `kashier:tx-${n}:SUCCESS`,
      providerRef: `tx-${n}`,
      kind: 'payment',
      status: 'completed',
      amount: TOTAL,
      currency: 'EGP',
    },
    confirmed: { kind: 'payment', status: 'SUCCESS' },
  });
};

/** The notifier runs after the answer (waitUntil): wait for the bell and the mail, then name what each carried. */
async function told(kind: string) {
  await vi.waitFor(() => expect(mail).toHaveBeenCalledTimes(1), { timeout: 10_000 });
  expect(mail.mock.calls[0]![1]).toMatchObject({
    kind,
    to: 'owner@example.test',
    orderNumber: 'ORD-1',
  });
  expect(bell.mock.calls.map(c => (c[1] as { type: string }).type)).toEqual([kind]);
}

describe('the merchant is told about online money on a cash or already paid order', () => {
  it('cash chosen, no parcel booked: the calm alert, by bell and email', async () => {
    await shop(CASH, { cash: true });
    await paid(CASH, 1);
    await told('paid_online_cash_chosen');
  });

  it('cash chosen and the parcel booked to collect: the courier alert, by bell and email', async () => {
    await shop(PARCEL, { cash: true });
    const stub = e.STORE_DO.get(e.STORE_DO.idFromName(PARCEL));
    await runInDurableObject(stub, (_i, s) => {
      s.storage.sql.exec(
        `INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, cod_amount, pickup_address, delivery_address, created_at, updated_at)
         VALUES ('sh1', ?, 'o1', 'bosta', 'TN1', 'picked_up', ?, '{}', '{}', ?, ?)`,
        PARCEL,
        TOTAL,
        NOW,
        NOW
      );
    });
    await paid(PARCEL, 1);
    await told('paid_online_on_cash_order');
  });

  it('a second online payment on the same order: the paid-twice alert, by bell and email', async () => {
    await shop(TWICE, { attempts: 2 });
    await paid(TWICE, 2);
    await paid(TWICE, 1);
    await told('duplicate_capture');
  });

  it('the earlier payment found by a status check on an already paid order is recorded and alerted too', async () => {
    await shop(CHECKED, { attempts: 2 });
    await paid(CHECKED, 2);
    await confirmPaymentFromProviderStatus({
      payment: {
        id: 'p1',
        status: 'pending',
        provider: 'kashier',
        metadata: {},
        amount: TOTAL,
        currency: 'EGP',
        transactionId: 'tx-1',
      },
      order: { id: 'o1', storeId: CHECKED, paymentStatus: 'paid', locale: null },
      providerStatus: {
        success: true,
        provider: 'kashier',
        transactionId: 'tx-1',
        invoiceId: 'tx-1',
        status: 'completed',
        amount: TOTAL,
        paidAmount: TOTAL,
        paidCurrency: 'EGP',
        currency: 'EGP',
      } as never,
      source: 'admin_refresh',
      triggeredByUserId: 'u1',
    });
    await told('duplicate_capture');
  });

  it('the same capture answered again with an old "pending" is no second payment and tells nobody again', async () => {
    await shop(AGAIN, { cash: true });
    await paid(AGAIN, 1);
    await told('paid_online_cash_chosen');
    mail.mockClear();
    bell.mockClear();
    const stub = e.STORE_DO.get(e.STORE_DO.idFromName(AGAIN));
    const stored = () =>
      runInDurableObject(stub, (_i, s) => ({
        captured: s.storage.sql
          .exec(`SELECT count(*) AS n FROM payments WHERE status = 'completed'`)
          .one().n,
        events: s.storage.sql.exec(`SELECT count(*) AS n FROM payment_events`).one().n,
      }));
    const before = await stored();
    for (let i = 0; i < 2; i++) {
      // the row as a caller read it before it asked the gateway; the signed message landed in between
      const r = await confirmPaymentFromProviderStatus({
        payment: {
          id: 'p1',
          status: 'pending',
          provider: 'kashier',
          metadata: {},
          amount: TOTAL,
          currency: 'EGP',
          transactionId: 'tx-1',
        },
        order: { id: 'o1', storeId: AGAIN, paymentStatus: 'paid', locale: null },
        providerStatus: {
          success: true,
          provider: 'kashier',
          transactionId: 'tx-1',
          invoiceId: 'tx-1',
          status: 'completed',
          amount: TOTAL,
          paidAmount: TOTAL,
          paidCurrency: 'EGP',
          currency: 'EGP',
        } as never,
        source: 'pay_retry',
        triggeredByUserId: null,
      });
      expect(r).toMatchObject({ paymentStatus: 'paid', statusChanged: false });
    }
    expect(await stored()).toEqual(before);
    expect(mail).not.toHaveBeenCalled();
    expect(bell).not.toHaveBeenCalled();
  });
});
