// Loyalty redemption at checkout on the PRODUCTION runtime: real workerd, a real StoreDO, the real OrderService and refund job.
// Ported from tests/integration/loyalty-redemption.test.ts (a Postgres test; production has no Postgres): every case title is kept.
// Stubbed: the feature map (loyalty on), the plan's order limit, wholesale pricing, and what leaves the system.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import { createPostgresRemovedClient, runWithRequestDb } from '@ebda/database';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import { TEST_PASSWORD_HASH } from '../workers-test/fixtures/test-password-hash';

type Row = Record<string, any>;
const out = vi.hoisted(() => ({ features: { loyalty: true } as Record<string, boolean> }));

// as wrangler.jsonc does for the Worker
vi.mock('@sentry/node', () => import('../src/cf/stubs/sentry-node'));
vi.mock('@sentry/profiling-node', () => import('../src/cf/stubs/sentry-profiling-node'));
vi.mock('../src/services/feature.service', () => ({
  featureService: {
    isFeatureEnabled: vi.fn(async (_s: string, f: string) => out.features[f] ?? false),
  },
}));
vi.mock('../src/services/plan-limit.service', async orig => ({
  ...(await orig<object>()),
  assertOrderAllowed: vi.fn(async () => undefined),
}));
vi.mock('../src/services/price-resolver.service', async orig => ({
  ...(await orig<object>()),
  wholesaleEntitledUncached: vi.fn(async () => false),
}));
vi.mock('../src/services/alerts.service', () => ({ sendAlert: vi.fn(async () => ({})) }));
vi.mock('../src/services/email-queue.service', () => ({
  SKIPPED_INVALID_RECIPIENT_ID: 'skipped-invalid-recipient',
  emailQueue: { enqueue: vi.fn(async () => 'queued') },
}));
vi.mock('../src/services/notification-dispatcher.service', () => ({
  notificationDispatcher: { dispatch: vi.fn(async () => undefined) },
}));
vi.mock('../src/services/onesignal.service', () => ({
  OneSignalService: { notifyAdminsOfRefund: vi.fn(async () => undefined) },
}));
vi.mock('../src/lib/inngest/client', () => ({
  inngest: {
    send: vi.fn(async () => undefined),
    createFunction: (_o: unknown, fn: unknown) => ({ fn }),
  },
}));

import '../src/lib/store-scope-resolver';
import { OrderService } from '../src/services/order.service';
import { handleOrderRefunded } from '../src/lib/inngest/functions/order-refunded';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
// Passthrough Inngest step (runs each step.run body inline): the order/refunded fanout runs synchronously
const step = { run: <T>(_id: string, fn: () => Promise<T>): Promise<T> => fn() };
const inRequest = <T>(f: () => Promise<T>) =>
  runWithRequestDb(() => createPostgresRemovedClient(() => undefined), f);

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  // the customers live in the store's own database, as in production
  await e.PLATFORM_DB.prepare(
    `INSERT OR REPLACE INTO system_settings (id, key, value) VALUES ('auth', 'customer_auth_cutover.__all', '{"on":true}')`
  ).run();
});
beforeEach(() => {
  out.features.loyalty = true;
});

const baseOrderData = {
  shippingAddress: {
    firstName: 'Cust',
    lastName: 'Test',
    address1: 'Block 1',
    city: 'Cairo',
    state: 'Capital',
    postalCode: '00000',
    country: 'EG',
    phone: '96551234567',
  },
  paymentMethod: 'paymob', // non-COD → no hold cap, no courier fanout at create
};

/** A store whose loyalty is on (1 fil per point, 500 minimum, up to the whole subtotal), one product of 10 EGP and one customer. */
async function shop() {
  const store = crypto.randomUUID();
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(store));
  const raw = async (name: string, args: object) =>
    (await stub.moneyOp(store, name, encodeRpc(args))) as
      | { ok: true; json: string }
      | { ok: false; code: string; status: number };
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Row[]);
  const ts = Date.now() - 1000;
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'Shop', ?1, 'owner', 'do', 'active', ?2, ?2)"
  )
    .bind(store, ts)
    .run();
  await raw('cancel', { orderId: 'nope' }); // binds the store
  await q(
    `INSERT OR REPLACE INTO store_config (store_id, accounting_enabled, loyalty_enabled, loyalty_settings) VALUES (?, 0, 1, ?)`,
    store,
    JSON.stringify({ pointsValue: 1, minRedeemPoints: 500, maxRedeemPercentage: 100 })
  );
  await q(
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', 'shop', 'owner')`,
    store
  );
  const productId = crypto.randomUUID();
  await q(
    `INSERT INTO products (id, store_id, name, slug, price, inventory, track_inventory, status) VALUES (?, ?, 'Redeemable Widget', 'widget', 10000, 1000, 0, 'active')`,
    productId,
    store
  );
  const customerId = `cust-${crypto.randomUUID()}`;
  await stub.authOp(
    store,
    'register',
    JSON.stringify({
      id: customerId,
      email: `${customerId}@example.test`,
      passwordHash: TEST_PASSWORD_HASH,
      firstName: 'Cust',
      lastName: 'Test',
      verification: { tokenHash: 'v'.repeat(64), expiresAt: Date.now() + 1e9, rowId: 'v1' },
    })
  );
  await q(
    `INSERT INTO customers (id, store_id, first_name, last_name, user_id) VALUES (?, ?, 'Cust', 'Test', ?)`,
    `crm-${customerId}`,
    store,
    customerId
  );
  const givePoints = (points: number) =>
    q(
      `INSERT INTO loyalty_points (id, store_id, customer_id, points, total_earned, tier) VALUES (?, ?, ?, ?, ?, 'bronze')`,
      crypto.randomUUID(),
      store,
      customerId,
      points,
      points
    );
  const balance = async () =>
    (
      await q('SELECT points, total_redeemed FROM loyalty_points WHERE customer_id = ?', customerId)
    )[0];
  const checkout = async (withCustomer: boolean, extra: object) => {
    const { CartService } = await import('../src/services/cart.service');
    const sessionId = `sess-${crypto.randomUUID()}`;
    return inRequest(async () => {
      await CartService.addItem(
        store,
        sessionId,
        productId,
        1,
        withCustomer ? customerId : undefined
      );
      const order = (await OrderService.create(
        store,
        withCustomer ? customerId : undefined,
        sessionId,
        { ...baseOrderData, ...extra } as never
      )) as Row;
      return order;
    });
  };
  return { store, stub, raw, q, productId, customerId, givePoints, balance, checkout };
}

describe('loyalty redemption on the store DO', () => {
  it('golden path: decrements balance, applies discount to total, logs redeem_discount', async () => {
    const s = await shop();
    await s.givePoints(2000);
    const order = await s.checkout(true, { pointsToRedeem: 1500 }); // 1 x 10 EGP = 10000 piastres subtotal

    // 1500 points @ 1 fil = 1500 piastres discount; subtotal 10000 → total 8500 (tax 0, shipping 0 for this store).
    const row = (await s.q('SELECT * FROM orders WHERE id = ?', order.id))[0]!;
    expect(row.subtotal).toBe(10_000);
    expect(row.loyalty_points_redeemed).toBe(1500);
    expect(row.loyalty_discount).toBe(1500);
    expect(row.discount).toBe(1500);
    expect(row.total).toBe(8500);

    // Balance decremented atomically.
    expect(await s.balance()).toMatchObject({ points: 500, total_redeemed: 1500 }); // 2000 - 1500

    // redeem_discount transaction logged with the order id.
    const redeemTx = (
      await s.q(
        "SELECT points FROM loyalty_transactions WHERE customer_id = ? AND order_id = ? AND type = 'redeem_discount'",
        s.customerId,
        order.id
      )
    )[0];
    expect(redeemTx).toBeTruthy();
    expect(redeemTx?.points).toBe(-1500);
  });

  it('caps the loyalty discount at the subtotal and reduces burned points', async () => {
    const s = await shop();
    await s.givePoints(50_000);
    const order = await s.checkout(true, { pointsToRedeem: 50_000 }); // would be 50000 piastres, capped at 10000

    const row = (await s.q('SELECT * FROM orders WHERE id = ?', order.id))[0]!;
    expect(row.loyalty_discount).toBe(10_000);
    expect(row.loyalty_points_redeemed).toBe(10_000); // pointsValue 1 → 10000 points
    expect(row.total).toBe(0);
    expect((await s.balance())?.points).toBe(40_000); // only 10000 burned
  });

  it('refund re-credits redeemed points exactly once (idempotent)', async () => {
    const s = await shop();
    await s.givePoints(2000);
    const order = await s.checkout(true, { pointsToRedeem: 1500 });
    expect((await s.balance())?.points).toBe(500);

    // On the DO the cancel section re-credits the points itself (the refund job skips the loyalty step for a DO store).
    // First refund → re-credit 1500.
    expect((await s.raw('cancel', { orderId: order.id })).ok).toBe(true);
    await inRequest(
      () => handleOrderRefunded(order.id, s.store, false, false, step) as Promise<unknown>
    );
    expect(await s.balance()).toMatchObject({ points: 2000, total_redeemed: 0 }); // 500 + 1500 back, unwound

    // Second refund (partial→full scenario) → no double credit.
    expect((await s.raw('cancel', { orderId: order.id })).ok).toBe(true);
    await inRequest(
      () => handleOrderRefunded(order.id, s.store, false, false, step) as Promise<unknown>
    );
    expect((await s.balance())?.points).toBe(2000); // still 2000, not 3500

    // Exactly one re-credit adjust row.
    const recreditRows = await s.q(
      "SELECT points FROM loyalty_transactions WHERE order_id = ? AND type = 'adjust'",
      order.id
    );
    expect(recreditRows).toHaveLength(1);
    expect(recreditRows[0]!.points).toBe(1500);
  });

  it('guest checkout ignores pointsToRedeem (no customer, no burn)', async () => {
    // Even if a guest somehow had points (they can't), no customerId means the redemption is ignored entirely.
    const s = await shop();
    const order = await s.checkout(false, { pointsToRedeem: 1500 });
    const row = (await s.q('SELECT * FROM orders WHERE id = ?', order.id))[0]!;
    expect(row.loyalty_points_redeemed ?? null).toBeNull();
    expect(row.loyalty_discount).toBe(0);
    expect(row.discount).toBe(0);
    expect(row.total).toBe(10_000);
  });

  // The checkout page keeps its Idempotency-Key after a refusal and presses again without the points: the refused try must
  // not have stored the key, or the second press (a changed body under a known key) would be an IDEMPOTENCY_CONFLICT.
  it('after a refused redemption the same key places the changed order, once', async () => {
    const s = await shop();
    await s.givePoints(500); // the shopper asks for more than is left
    const { CartService } = await import('../src/services/cart.service');
    const sessionId = `sess-${crypto.randomUUID()}`;
    const key = crypto.randomUUID();
    await inRequest(() => CartService.addItem(s.store, sessionId, s.productId, 1, s.customerId));
    const press = (extra: object) =>
      inRequest(
        async () =>
          (await OrderService.create(
            s.store,
            s.customerId,
            sessionId,
            { ...baseOrderData, ...extra } as never,
            undefined,
            { idempotencyKey: key }
          )) as Row
      );

    await expect(press({ pointsToRedeem: 1000 })).rejects.toMatchObject({
      code: 'LOYALTY_POINTS_ALREADY_USED',
    });
    const order = await press({});

    const rows = await s.q('SELECT * FROM orders WHERE customer_id = ?', s.customerId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: order.id, total: 10_000, loyalty_discount: 0 });
    expect(rows[0]!.idempotency_key).toBeTruthy();
    expect((await s.balance())?.points).toBe(500); // nothing was burned
  });

  it('concurrent double-redeem race: only one succeeds, balance never negative', async () => {
    const s = await shop();
    await s.givePoints(1000); // only enough for ONE 1000-point redeem
    // two checkouts of the same shopper at once (the DO runs the sections one after the other)
    const place = (phone: string) =>
      s.raw('createOrder', {
        lines: [{ productId: s.productId, quantity: 1 }],
        customerId: s.customerId,
        pointsToRedeem: 1000,
        loyaltyFeatureEnabled: true,
        paymentMethod: 'card',
        shippingAddress: { name: 'A', phone },
      });
    const results = await Promise.all([place('+201001111111'), place('+201002222222')]);
    // DOUBLE-REDEEM-REFUSE-1222: the shopper saw a total WITH the redemption; the order whose points were already spent is
    // REFUSED (409 LOYALTY_POINTS_ALREADY_USED, "refresh the total"), never placed at full price. The Postgres file saw the
    // same refusal; the DO had been placing the second order with discount 0.
    const placed = results.filter(r => r.ok);
    const refused = results.filter(r => !r.ok) as Array<{ code: string; status: number }>;
    expect(placed).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ code: 'LOYALTY_POINTS_ALREADY_USED', status: 409 });
    expect(decodeRpc<Row>((placed[0] as { json: string }).json).loyaltyDiscount).toBe(1000);
    // the refused order left nothing behind: one order row, not two
    expect(
      (await s.q('SELECT COUNT(*) AS n FROM orders WHERE customer_id = ?', s.customerId))[0]!.n
    ).toBe(1);
    const balance = await s.balance();
    expect(balance?.points).toBe(0); // exactly one 1000-point burn
    expect(balance?.points).toBeGreaterThanOrEqual(0); // never negative
    // Exactly one redeem_discount transaction.
    expect(
      (
        await s.q(
          "SELECT COUNT(*) AS n FROM loyalty_transactions WHERE customer_id = ? AND type = 'redeem_discount'",
          s.customerId
        )
      )[0]!.n
    ).toBe(1);
  });
});
