import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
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

/** The payment row as the money code leaves it: a declined gateway payment does not close the cash or InstaPay row beside it. */
function rowStatus(provider: string, pay: string): string {
  if (pay === 'paid') return 'completed';
  if (pay === 'refunded' || pay === 'disputed') return pay;
  if (provider === 'cod') return 'cod_pending';
  return provider === 'instapay' || pay === 'unpaid' ? 'pending' : 'failed';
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
           VALUES (?, ?, ?, ?, ?, ?, 'EGP', ?, ?)`,
          `${id}:${number}:${i}`,
          `${id}:${number}`,
          provider,
          rowStatus(provider, o.pay),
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

  it('every payment status with every way to pay: the figure and the list give the same answer', async () => {
    const ways: Record<string, string[]> = {
      phone: [],
      cash: ['cod'],
      instapay: ['instapay'],
      card: ['paymob'],
      'cash+link': ['cod', 'paymob'],
      'instapay+link': ['instapay', 'paymob'],
    };
    const counts: Record<string, string[]> = {
      unpaid: ['phone', 'cash', 'instapay', 'cash+link', 'instapay+link'],
      // a declined card alone is a checkout somebody left; a declined link leaves the cash or the transfer due
      failed: ['cash', 'instapay', 'cash+link', 'instapay+link'],
      paid: [],
      refunded: [],
      disputed: [],
    };
    const orders = Object.fromEntries(
      Object.keys(counts).flatMap(pay =>
        Object.entries(ways).map(([way, providers]) => [
          `${pay}:${way}`,
          { total: 1_000, status: 'confirmed', pay, providers },
        ])
      )
    );
    await shop('waiting-shop-table', orders);
    const want = Object.entries(counts).flatMap(([pay, list]) => list.map(way => `${pay}:${way}`));
    expect(await numbers('waiting-shop-table')).toEqual(want.sort());
    expect(await AnalyticsService.getWaitingForPayment('waiting-shop-table', window)).toEqual({
      orders: want.length,
      amount: want.length * 1_000,
    });
  });

  it('played through: a cash order, its payment link declined, then delivered', async () => {
    const id = 'waiting-shop-link';
    await shop(id, {});
    const stub = e.STORE_DO.get(e.STORE_DO.idFromName(id));
    const op = async (name: string, args: object) => {
      const a = (await stub.moneyOp(id, name, encodeRpc(args))) as
        | { ok: true; json: string }
        | { ok: false; code: string };
      if (!a.ok) throw new Error(`${name} refused ${a.code}`);
      return decodeRpc<{ orderId: string; total: number }>(a.json);
    };
    await runInDurableObject(stub, (_i, s) => {
      s.storage.sql.exec(
        `INSERT INTO products (id, store_id, name, slug, price, inventory, status) VALUES ('p1', ?, 'Shirt', 'shirt', 32600, 5, 'active')`,
        id
      );
    });
    const figure = () =>
      AnalyticsService.getWaitingForPayment(id, {
        startDate: window.startDate,
        endDate: new Date(Date.now() + DAY),
      });
    const { orderId, total } = await op('createOrder', {
      lines: [{ productId: 'p1', quantity: 1 }],
      shippingAddress: { phone: '01000000001' },
      paymentMethod: 'cod',
    });
    await op('paymentCreate', { orderId, provider: 'cod', amount: total });
    expect(await figure()).toEqual({ orders: 1, amount: total });

    const ref = `tx-${id}`;
    await op('paymentCreate', { orderId, provider: 'paymob', amount: total, transactionId: ref });
    await op('paymentWebhook', {
      input: {
        provider: 'paymob',
        eventId: 'declined-1',
        providerRef: ref,
        kind: 'payment',
        status: 'failed',
        amount: total,
        currency: 'EGP',
      },
    });
    const pay = () =>
      runInDurableObject(
        stub,
        (_i, s) => s.storage.sql.exec('SELECT payment_status AS p FROM orders').one().p
      );
    expect(await pay()).toBe('failed');
    expect(await figure()).toEqual({ orders: 1, amount: total });

    for (const status of ['confirmed', 'processing', 'shipped', 'delivered'])
      await op('orderStatus', { orderId, status });
    expect(await pay()).toBe('paid');
    expect(await figure()).toEqual({ orders: 0, amount: 0 });
  });
});
