import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

// The dashboard figure "waiting for payment" looked for a payment status no order has, so it was always 0. It counts cash to
// collect and InstaPay transfers the shop has not confirmed, only what is still owed, and the order list behind it holds exactly
// those orders. Two real shops on real StoreDOs, the real services; only the queue client is replaced.
vi.mock('../src/lib/inngest/client', () => ({
  inngest: { send: vi.fn(async () => undefined), createFunction: () => ({}) },
}));

import '../src/lib/store-scope-resolver';
import { AnalyticsService } from '../src/services/analytics.service';
import { OrderService } from '../src/services/order.service';
import { storeDb } from '../src/lib/repo-factory';
import { waitingForPayment } from '../src/lib/waiting-for-payment';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const A = 'waiting-shop-a';
const B = 'waiting-shop-b';
const DAY = 86_400_000;
const NOW = Date.now();
const window = { startDate: new Date(NOW - 7 * DAY), endDate: new Date(NOW) };

interface Row {
  total: number;
  status: string;
  pay: string;
  providers?: string[];
  refunded?: number;
  wallet?: number;
  daysAgo?: number;
}

async function shop(id: string, orders: Record<string, Row>) {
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
    for (const [number, o] of Object.entries(orders)) {
      const at = NOW - (o.daysAgo ?? 1) * DAY;
      s.storage.sql.exec(
        `INSERT INTO orders (id, store_id, order_number, status, payment_status, subtotal, total, wallet_amount, currency, shipping_address, billing_address, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'EGP', '{}', '{}', ?, ?)`,
        `${id}:${number}`,
        id,
        number,
        o.status,
        o.pay,
        o.total,
        o.total,
        o.wallet ?? 0,
        at,
        at
      );
      (o.providers ?? []).forEach((provider, i) =>
        s.storage.sql.exec(
          `INSERT INTO payments (id, order_id, provider, status, amount, refunded_amount, currency, created_at, updated_at)
           VALUES (?, ?, ?, 'pending', ?, ?, 'EGP', ?, ?)`,
          `${id}:${number}:${i}`,
          `${id}:${number}`,
          provider,
          o.total,
          o.refunded ?? 0,
          at + i,
          at + i
        )
      );
    }
  });
}

const numbers = async (storeId: string, search?: string) =>
  (
    (
      await OrderService.list(storeId, {
        paymentStatus: 'waiting',
        from: window.startDate,
        to: window.endDate,
        search,
      })
    ).orders as Array<{ orderNumber: string }>
  )
    .map(o => o.orderNumber)
    .sort();

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never).catch(
    () => undefined
  );
  await shop(A, {
    'W-CASH': { total: 32_600, status: 'confirmed', pay: 'unpaid', providers: ['cod'] },
    'W-INSTAPAY': {
      total: 18_000,
      status: 'awaiting_payment_confirmation',
      pay: 'unpaid',
      providers: ['instapay'],
    },
    'W-PHONE': { total: 1_000, status: 'pending', pay: 'unpaid' },
    'W-CARD-THEN-CASH': {
      total: 2_000,
      status: 'confirmed',
      pay: 'unpaid',
      providers: ['paymob', 'cod'],
    },
    // 10,000, of which 1,500 came from the wallet and 2,500 went back: 6,000 still owed
    'W-PART': {
      total: 10_000,
      status: 'delivered',
      pay: 'unpaid',
      providers: ['cod'],
      wallet: 1_500,
      refunded: 2_500,
    },
    'N-CANCELLED': { total: 500, status: 'cancelled', pay: 'unpaid', providers: ['cod'] },
    'N-REFUNDED': { total: 700, status: 'refunded', pay: 'refunded', providers: ['cod'] },
    'N-REFUNDED-UNPAID': { total: 710, status: 'refunded', pay: 'unpaid', providers: ['cod'] },
    'N-PAID': { total: 900, status: 'delivered', pay: 'paid', providers: ['cod'] },
    'N-LEFT-CARD': { total: 800, status: 'pending', pay: 'unpaid', providers: ['paymob'] },
    'N-OLD': { total: 400, status: 'confirmed', pay: 'unpaid', providers: ['cod'], daysAgo: 20 },
  });
  await shop(B, {
    'B-CASH': { total: 77_700, status: 'confirmed', pay: 'unpaid', providers: ['cod'] },
  });
});

describe('waiting for payment', () => {
  const owed = 32_600 + 18_000 + 1_000 + 2_000 + 6_000;

  it('counts cash and unconfirmed InstaPay with what is still owed; cancelled, refunded, paid and left card checkouts do not count', async () => {
    expect(await AnalyticsService.getWaitingForPayment(A, window)).toEqual({
      orders: 5,
      amount: owed,
    });
  });

  it('the list behind the figure holds exactly those orders, also together with a search', async () => {
    expect(await numbers(A)).toEqual([
      'W-CARD-THEN-CASH',
      'W-CASH',
      'W-INSTAPAY',
      'W-PART',
      'W-PHONE',
    ]);
    expect(await numbers(A, 'W-INSTAPAY')).toEqual(['W-INSTAPAY']);
    expect(await numbers(A, 'N-PAID')).toEqual([]);
  });

  it('two shops never mix, in the figure or in the list', async () => {
    expect(await AnalyticsService.getWaitingForPayment(B, window)).toEqual({
      orders: 1,
      amount: 77_700,
    });
    expect(await numbers(B)).toEqual(['B-CASH']);
  });

  it('reads page by page without losing or repeating an order', async () => {
    const all = { from: window.startDate, to: window.endDate };
    for (const pageSize of [1, 2, 5])
      expect(await waitingForPayment(await storeDb(A), A, all, pageSize)).toEqual({
        orders: 5,
        amount: owed,
      });
  });
});
