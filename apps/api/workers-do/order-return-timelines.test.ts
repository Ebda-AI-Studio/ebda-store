// The order timeline and the return timeline on a Durable Object store, on workerd with real StoreDOs and the platform D1.
// Real: the routes, the store access check, the permission check, the audit WRITE path (auditLog -> insertAuditLog -> audit-sink
// -> the StoreDO) and the timeline READ (listAuditWithActors). Stubbed: sign-in (the user comes from a header), the rate limiter,
// the alert and the identity name lookup.
import { createServer } from 'node:http';
import express from 'express';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { handleAsNodeRequest } from 'cloudflare:node';
import { createPostgresRemovedClient, runInStoreScope, runWithRequestDb } from '@ebda/database';
import type { NextFunction, Request, Response } from 'express';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

vi.mock('@sentry/node', () => import('../src/cf/stubs/sentry-node'));
vi.mock('@sentry/profiling-node', () => import('../src/cf/stubs/sentry-profiling-node'));
vi.mock('../src/middleware/auth', async orig => ({
  ...(await orig<object>()),
  authenticate: (req: Request, _res: Response, next: NextFunction) => {
    req.user = {
      userId: String(req.headers['x-test-user']),
      role: String(req.headers['x-test-role'] ?? 'store_admin'),
      storeId: req.params.storeId, // a customer's token names the store it was issued for
    } as Request['user'];
    next();
  },
}));
vi.mock('../src/middleware/security', async orig => ({
  ...(await orig<object>()),
  writeLimiter: (_q: Request, _s: Response, next: NextFunction) => next(),
  adminReadLimiter: (_q: Request, _s: Response, next: NextFunction) => next(),
}));
vi.mock('../src/services/alerts.service', () => ({ sendAlert: vi.fn(async () => ({})) }));
vi.mock('../src/services/feature.service', () => ({
  featureService: { isFeatureEnabled: async () => true },
}));
// the Store row is authoritative in D1 (the Postgres client is the removed stub here), as in return-service-path.test.ts
vi.mock('@ebda/database', async orig => {
  const real = await orig<typeof import('@ebda/database')>();
  const store = { id: 'x', name: 'Shop', nameAr: 'Shop', settings: {} };
  return {
    ...real,
    withStore: vi.fn(async (_id: string, fn: (tx: unknown) => unknown) =>
      fn({ store: { findUnique: async () => store, findFirst: async () => store } })
    ),
  };
});
vi.mock('../src/services/email-queue.service', () => ({
  SKIPPED_INVALID_RECIPIENT_ID: 'skipped-invalid-recipient',
  emailQueue: { enqueue: vi.fn(async () => 'queued') },
}));
vi.mock('../src/services/notification-dispatcher.service', () => ({
  notificationDispatcher: { dispatch: vi.fn(async () => undefined) },
}));
vi.mock('../src/lib/inngest/client', () => ({
  inngest: {
    send: vi.fn(async () => undefined),
    createFunction: (_o: unknown, fn: unknown) => ({ fn }),
  },
}));
vi.mock('../src/lib/identity-client', async orig => ({
  ...(await orig<object>()),
  getAccountsBrief: async (ids: string[]) =>
    ids.map(id => ({ id, firstName: 'Staff', lastName: 'Member', role: 'staff' })),
}));

import '../src/lib/store-scope-resolver';
import orderRoutes from '../src/routes/order.routes';
import returnRoutes from '../src/routes/return.routes';
import shippingCarrierRoutes from '../src/routes/shipping-carrier.routes';
import { auditLog } from '../src/middleware/security';
import { orderNoNews } from '../src/lib/order-news';
import { writeMerchantAudit } from '../src/mcp/run-as-merchant';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const PORT = 4874;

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
  app.use('/stores/:storeId/orders', orderRoutes);
  app.use('/stores/:storeId/returns', returnRoutes);
  app.use('/stores', shippingCarrierRoutes); // the customer tracking read: /stores/public/:storeId/orders/:orderId/tracking
  app.use(
    (
      err: { statusCode?: number; code?: string; message?: string },
      _req: Request,
      res: Response,
      _next: NextFunction
    ) =>
      res.status(err.statusCode ?? 500).json({
        error: { code: err.code, message: err.message, stack: (err as { stack?: string }).stack },
      })
  );
  createServer(app).listen(PORT);
});

async function http(path: string, user: string, role = 'store_admin', body?: object) {
  const res = await runWithRequestDb(
    () => createPostgresRemovedClient(() => undefined),
    () =>
      handleAsNodeRequest(
        PORT,
        new Request(`http://x${path}`, {
          method: body ? 'POST' : 'GET',
          headers: {
            'x-test-user': user,
            'x-test-role': role,
            ...(body
              ? {
                  'content-type': 'application/json',
                  // body-parser reads nothing without it
                  'content-length': String(new TextEncoder().encode(JSON.stringify(body)).length),
                }
              : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        })
      )
  );
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) as any };
}

async function shop() {
  const id = crypto.randomUUID();
  const owner = `owner-${id}`;
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(id));
  const q = (sql: string, ...p: unknown[]) =>
    runInDurableObject(
      stub,
      (_i, s) => s.storage.sql.exec(sql, ...p).toArray() as Array<Record<string, unknown>>
    );
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'Shop', ?1, ?2, 'do', 'active', ?3, ?3)"
  )
    .bind(id, owner, Date.now())
    .run();
  await stub.moneyOp(id, 'cancel', { orderId: 'nope' } as never).catch(() => undefined); // binds the store
  await q(
    `INSERT OR REPLACE INTO store_profile (store_id, name, slug, owner_id) VALUES (?, 'Shop', ?, ?)`,
    id,
    id,
    owner
  );
  const orderId = crypto.randomUUID();
  const now = Date.now();
  await q(
    `INSERT INTO orders (id, store_id, order_number, status, subtotal, total, shipping_address, billing_address, created_at, updated_at) VALUES (?, ?, ?, 'pending', 1000, 1000, '{}', '{}', ?, ?)`,
    orderId,
    id,
    `ORD-${orderId.slice(0, 6)}`,
    now,
    now
  );
  const returnId = crypto.randomUUID();
  await q(
    `INSERT INTO returns (id, store_id, order_id, customer_id, return_number, type, status, reason, refund_amount, created_at, updated_at)
     VALUES (?, ?, ?, 'cust', ?, 'return', 'approved', 'x', 1000, ?, ?)`,
    returnId,
    id,
    orderId,
    `RET-${returnId.slice(0, 6)}`,
    now,
    now
  );
  return { id, owner, orderId, returnId, q };
}

describe('timelines of a Durable Object store', () => {
  // the order routes write most of their audit rows with no store named, inside the store's request scope
  const writeLikeTheOrderRoutes = (
    s: { id: string; orderId: string },
    action: string,
    details: object
  ) =>
    runInStoreScope(s.id, () =>
      auditLog({
        action,
        userId: 'staff-1',
        resourceType: 'order',
        resourceId: s.orderId,
        details,
      })
    );

  it('a return completed on the returns screen is on the order timeline, once (row 4149)', async () => {
    const s = await shop();
    const done = () => s.q(`UPDATE returns SET status = 'completed' WHERE id = ?`, s.returnId);
    const rows = async () =>
      (await http(`/stores/${s.id}/orders/${s.orderId}/timeline`, s.owner)).json.data
        .timeline as Array<{ kind: string }>;
    const count = async (kind: string) => (await rows()).filter(x => x.kind === kind).length;
    expect(await count('return.completed')).toBe(0); // only approved: not an event yet
    await done();
    expect(await count('return.completed')).toBe(1);
    // an exchange pays nothing back: it has words of its own
    await s.q(`UPDATE returns SET type = 'exchange' WHERE id = ?`, s.returnId);
    expect(await count('return.exchange_completed')).toBe(1);
    expect(await count('return.completed')).toBe(0);
    await s.q(`UPDATE returns SET type = 'return' WHERE id = ?`, s.returnId);
    // the order page's own refund writes `order.partial_refund` naming the return: still one line for it
    await writeLikeTheOrderRoutes(s, 'order.partial_refund', { returnId: s.returnId });
    expect(await count('order.partial_refund')).toBe(1);
    expect(await count('return.completed')).toBe(0);
  });

  it('order timeline: rows written the way the order routes write them come back, and the route does not 500', async () => {
    const s = await shop();
    await writeLikeTheOrderRoutes(s, 'order.payment_refreshed', { notes: 'checked' });
    const r = await http(`/stores/${s.id}/orders/${s.orderId}/timeline`, s.owner);
    expect(r.status, r.text).toBe(200);
    const kinds = r.json.data.timeline.map((x: { kind: string }) => x.kind);
    expect(kinds).toContain('order.payment_refreshed');
  });

  it('customer view: the named events only, no notes, no staff names, no internal actions', async () => {
    const s = await shop();
    await s.q(`UPDATE orders SET customer_id = 'cust-1' WHERE id = ?`, s.orderId);
    await writeLikeTheOrderRoutes(s, 'order.admin_created', { notes: 'typed in by staff' });
    await writeLikeTheOrderRoutes(s, 'order.payment_refreshed', { notes: 'internal' });
    await writeLikeTheOrderRoutes(s, 'order.moq_override', { notes: 'waived' });
    await writeLikeTheOrderRoutes(s, 'order.partial_refund', { notes: 'staff note on refund' });
    const merchant = await http(`/stores/${s.id}/orders/${s.orderId}/timeline`, s.owner);
    const staffNames = merchant.json.data.timeline.map((x: { actorName?: string }) => x.actorName);
    expect(staffNames).toContain('Staff Member'); // the merchant sees who acted
    const c = await http(`/stores/${s.id}/orders/${s.orderId}/timeline`, 'cust-1', 'customer');
    expect(c.status, c.text).toBe(200);
    const rows = c.json.data.timeline as Array<{
      kind: string;
      actorName?: string;
      details?: string;
    }>;
    const kinds = rows.map(x => x.kind);
    expect(kinds).toContain('order.partial_refund');
    for (const hidden of ['order.admin_created', 'order.payment_refreshed', 'order.moq_override'])
      expect(kinds).not.toContain(hidden);
    expect(rows.every(x => !x.actorName && !x.details)).toBe(true);
    expect(c.text).not.toContain('staff note on refund');
    // another shopper of the same store sees nothing of this order
    const other = await http(`/stores/${s.id}/orders/${s.orderId}/timeline`, 'cust-2', 'customer');
    expect(other.status).toBe(404);
  });

  // The assistant / MCP writer (`writeMerchantAudit`, real): several rows under one action name, the outcome in `details.phase`.
  const assistant = (
    s: { id: string },
    resourceType: string,
    resourceId: string,
    action: string,
    phase: 'intent' | 'completed' | 'failed',
    extra?: Record<string, unknown>
  ) =>
    writeMerchantAudit(
      {
        storeId: s.id,
        userId: 'staff-1',
        tool: 'test_tool',
        actor: 'assistant',
        audit: { action, resourceType, resourceId },
        details: {},
      } as never,
      phase,
      extra
    );
  const kindsOf = (r: { json: any }) =>
    (r.json.data.timeline as Array<{ kind: string }>).map(x => x.kind);

  it('only a COMPLETED action is an event: a pending cancel (later declined) and a failed refund are never shown, to the customer or the merchant', async () => {
    const s = await shop();
    await s.q(`UPDATE orders SET customer_id = 'cust-1' WHERE id = ?`, s.orderId);
    // a cancel asked for and waiting for approval, which the merchant then declines: only the request was ever written
    await assistant(s, 'order', s.orderId, 'order.cancelled', 'intent', {
      outcome: 'pending_approval',
    });
    // a refund the provider refused
    await assistant(s, 'order', s.orderId, 'order.refund_via_provider', 'intent');
    await assistant(s, 'order', s.orderId, 'order.refund_via_provider', 'failed', {
      error: 'provider refused',
    });
    for (const [who, role] of [
      [s.owner, 'store_admin'],
      ['cust-1', 'customer'],
    ] as const) {
      const r = await http(`/stores/${s.id}/orders/${s.orderId}/timeline`, who, role);
      expect(r.status, r.text).toBe(200);
      expect(kindsOf(r)).not.toContain('order.cancelled');
      expect(kindsOf(r)).not.toContain('order.refund_via_provider');
    }
  });

  it('a completed refund shows once (its intent row is not a second event); two partial refunds show twice', async () => {
    const s = await shop();
    await s.q(`UPDATE orders SET customer_id = 'cust-1' WHERE id = ?`, s.orderId);
    await assistant(s, 'order', s.orderId, 'order.refund_via_provider', 'intent');
    await assistant(s, 'order', s.orderId, 'order.refund_via_provider', 'completed');
    for (let i = 0; i < 2; i++) {
      await assistant(s, 'order', s.orderId, 'order.partial_refund', 'intent');
      await assistant(s, 'order', s.orderId, 'order.partial_refund', 'completed');
    }
    for (const [who, role] of [
      [s.owner, 'store_admin'],
      ['cust-1', 'customer'],
    ] as const) {
      const r = await http(`/stores/${s.id}/orders/${s.orderId}/timeline`, who, role);
      expect(kindsOf(r).filter(k => k === 'order.refund_via_provider')).toHaveLength(1);
      expect(kindsOf(r).filter(k => k === 'order.partial_refund')).toHaveLength(2);
    }
  });

  it('a cancel that is also an OrderEvent shows once, not as an audit row and an event', async () => {
    const s = await shop();
    const now = Date.now();
    await s.q(
      `INSERT INTO order_events (id, store_id, order_id, from_status, to_status, created_at) VALUES (?, ?, ?, 'pending', 'cancelled', ?)`,
      crypto.randomUUID(),
      s.id,
      s.orderId,
      now
    );
    await assistant(s, 'order', s.orderId, 'order.cancelled', 'intent');
    await assistant(s, 'order', s.orderId, 'order.cancelled', 'completed');
    const r = await http(`/stores/${s.id}/orders/${s.orderId}/timeline`, s.owner);
    expect(kindsOf(r).filter(k => k === 'order.cancelled')).toHaveLength(1);
  });

  const addEvent = (
    s: { id: string; orderId: string; q: Function },
    from: string,
    to: string,
    at = Date.now()
  ) =>
    s.q(
      `INSERT INTO order_events (id, store_id, order_id, from_status, to_status, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      crypto.randomUUID(),
      s.id,
      s.orderId,
      from,
      to,
      at
    );
  const rowsOf = (r: { json: any }) =>
    r.json.data.timeline as Array<{ kind: string; actorName?: string }>;

  it('a FULL provider refund (a refunded OrderEvent beside it) shows once; a partial or queued one (no such event) still shows', async () => {
    const full = await shop();
    await full.q(`UPDATE orders SET customer_id = 'cust-1' WHERE id = ?`, full.orderId);
    await addEvent(full, 'delivered', 'refunded');
    await assistant(full, 'order', full.orderId, 'order.refund_via_provider', 'intent');
    await assistant(full, 'order', full.orderId, 'order.refund_via_provider', 'completed');
    for (const [who, role] of [
      [full.owner, 'store_admin'],
      ['cust-1', 'customer'],
    ] as const) {
      const k = kindsOf(
        await http(`/stores/${full.id}/orders/${full.orderId}/timeline`, who, role)
      );
      expect(k.filter(x => x === 'order.refunded')).toHaveLength(1);
      expect(k).not.toContain('order.refund_via_provider');
    }
    const partial = await shop();
    await partial.q(`UPDATE orders SET customer_id = 'cust-1' WHERE id = ?`, partial.orderId);
    await assistant(partial, 'order', partial.orderId, 'order.refund_via_provider', 'completed');
    for (const [who, role] of [
      [partial.owner, 'store_admin'],
      ['cust-1', 'customer'],
    ] as const) {
      const k = kindsOf(
        await http(`/stores/${partial.id}/orders/${partial.orderId}/timeline`, who, role)
      );
      expect(k.filter(x => x === 'order.refund_via_provider')).toHaveLength(1);
    }
  });

  // Fixed times, never the wall clock: the order is filed long before, every event and audit row is stamped by hand.
  const T0 = Date.UTC(2026, 5, 1, 10, 0, 0);
  const fixedShop = async () => {
    const s = await shop();
    await s.q(`UPDATE orders SET created_at = ? WHERE id = ?`, T0 - 86_400_000, s.orderId);
    return s;
  };
  /** The assistant's completed row (real shape, no status) stamped at T0 + sec. */
  const assistantAt = async (
    s: Awaited<ReturnType<typeof shop>>,
    action: string,
    sec: number,
    extra?: Record<string, unknown>
  ) => {
    await assistant(s, 'order', s.orderId, action, 'completed', extra);
    await s.q(
      `UPDATE audit_logs SET created_at = ? WHERE resource_id = ? AND action = ? AND created_at > ?`,
      T0 + sec * 1000,
      s.orderId,
      action,
      T0 + 3_600_000
    );
  };

  it('a status change by a tool (order.status_updated, order.cancelled) shows once, and the merchant keeps who did it', async () => {
    const s = await fixedShop();
    await addEvent(s, 'pending', 'shipped', T0);
    // the REAL assistant row: its details are only `via` and `conversationId` (kit.ts), never the new status
    await assistantAt(s, 'order.status_updated', 1);
    await addEvent(s, 'shipped', 'cancelled', T0 + 20_000);
    await assistantAt(s, 'order.cancelled', 21);
    const rows = rowsOf(await http(`/stores/${s.id}/orders/${s.orderId}/timeline`, s.owner));
    expect(rows.filter(x => x.kind === 'order.shipped')).toHaveLength(1);
    expect(rows.filter(x => x.kind === 'order.cancelled')).toHaveLength(1);
    expect(rows.map(x => x.kind)).not.toContain('order.status_updated');
    expect(rows.find(x => x.kind === 'order.shipped')?.actorName).toBe('Staff Member');
    expect(rows.find(x => x.kind === 'order.cancelled')?.actorName).toBe('Staff Member');
  });

  it('shipped then cancelled: a status-less row that sits nearer the cancel still takes shipped; the cancelled row takes the cancel', async () => {
    const s = await fixedShop();
    await addEvent(s, 'confirmed', 'shipped', T0);
    await addEvent(s, 'shipped', 'cancelled', T0 + 30_000);
    await assistantAt(s, 'order.status_updated', 28);
    await assistantAt(s, 'order.cancelled', 34);
    const rows = rowsOf(await http(`/stores/${s.id}/orders/${s.orderId}/timeline`, s.owner));
    expect(rows.filter(x => x.kind === 'order.cancelled')).toHaveLength(1);
    expect(rows.filter(x => x.kind === 'order.shipped')).toHaveLength(1);
    expect(rows.map(x => x.kind)).not.toContain('order.status_updated');
    expect(rows.find(x => x.kind === 'order.shipped')?.actorName).toBe('Staff Member');
  });

  it('delivered followed at once by a full provider money-back: two events, two rows, no stray audit row', async () => {
    const s = await fixedShop();
    await addEvent(s, 'shipped', 'delivered', T0);
    await addEvent(s, 'delivered', 'refunded', T0 + 2_000);
    await assistantAt(s, 'order.status_updated', 3);
    await assistantAt(s, 'order.refund_via_provider', 6);
    const k = rowsOf(await http(`/stores/${s.id}/orders/${s.orderId}/timeline`, s.owner)).map(
      x => x.kind
    );
    expect(k.filter(x => x === 'order.delivered')).toHaveLength(1);
    expect(k.filter(x => x === 'order.refunded')).toHaveLength(1);
    expect(k).not.toContain('order.refund_via_provider');
    expect(k).not.toContain('order.status_updated');
  });

  it('one assistant action lends its name to ONE event: a carrier update just after its row stays unnamed', async () => {
    const s = await fixedShop();
    // the assistant ships the order (real row: no status in its details); the carrier marks it delivered 1 s after the row
    await addEvent(s, 'confirmed', 'shipped', T0);
    await assistantAt(s, 'order.status_updated', 9);
    await addEvent(s, 'shipped', 'delivered', T0 + 10_000);
    const rows = rowsOf(await http(`/stores/${s.id}/orders/${s.orderId}/timeline`, s.owner));
    expect(rows.filter(x => x.kind === 'order.shipped')).toHaveLength(1);
    expect(rows.filter(x => x.kind === 'order.delivered')).toHaveLength(1);
    expect(rows.map(x => x.kind)).not.toContain('order.status_updated');
    expect(rows.find(x => x.kind === 'order.shipped')?.actorName).toBe('Staff Member');
    expect(rows.find(x => x.kind === 'order.delivered')?.actorName).toBeUndefined();
  });

  it('one assistant row and two events before it within a minute: the nearer earlier event takes the name', async () => {
    const s = await fixedShop();
    await addEvent(s, 'pending', 'confirmed', T0);
    await addEvent(s, 'confirmed', 'processing', T0 + 15_000);
    await assistantAt(s, 'order.status_updated', 20);
    const rows = rowsOf(await http(`/stores/${s.id}/orders/${s.orderId}/timeline`, s.owner));
    expect(rows.find(x => x.kind === 'order.processing')?.actorName).toBe('Staff Member');
    expect(rows.find(x => x.kind === 'order.confirmed')?.actorName).toBeUndefined();
  });

  describe('the real /ship route: the merchant who ships is named on "Order shipped"', () => {
    const SHIP = { carrier: 'manual', manual: { carrierName: 'Own van', trackingNumber: 'T-1' } };
    const processingShop = async () => {
      const s = await fixedShop();
      await s.q(`UPDATE orders SET status = 'processing' WHERE id = ?`, s.orderId);
      return s;
    };
    const ship = (s: { id: string; orderId: string; owner: string }) =>
      http(`/stores/${s.id}/orders/${s.orderId}/ship`, s.owner, 'store_admin', SHIP);
    const bookedRows = (s: { q: Function; orderId: string }) =>
      s.q(
        `SELECT details FROM audit_logs WHERE resource_id = ? AND action = 'shipment.booked'`,
        s.orderId
      ) as Promise<unknown[]>;

    it('a merchant ships: the timeline names them on "Order shipped", and the booking is its own line', async () => {
      const s = await processingShop();
      const r = await ship(s);
      expect(r.status, r.text).toBe(201);
      const rows = rowsOf(await http(`/stores/${s.id}/orders/${s.orderId}/timeline`, s.owner));
      expect(rows.find(x => x.kind === 'order.shipped')?.actorName).toBe('Staff Member');
      expect(rows.filter(x => x.kind === 'shipment.booked')).toHaveLength(1);
      // the row stores the carrier the booking really used (read from the shipment, not from the request)
      const stored = (await bookedRows(s)) as Array<{ details: string }>;
      expect(JSON.parse(stored[0].details)).toMatchObject({
        toStatus: 'shipped',
        carrier: 'manual',
      });
    });

    it("a carrier's automatic update names nobody", async () => {
      const s = await processingShop();
      expect((await ship(s)).status).toBe(201);
      await addEvent(s, 'shipped', 'delivered', Date.now() + 5_000);
      const rows = rowsOf(await http(`/stores/${s.id}/orders/${s.orderId}/timeline`, s.owner));
      expect(rows.find(x => x.kind === 'order.delivered')?.actorName).toBeUndefined();
      // an order shipped with no merchant row at all (the automatic booking after confirmation) is named by nobody either
      const auto = await processingShop();
      await addEvent(auto, 'processing', 'shipped', T0);
      const autoRows = rowsOf(
        await http(`/stores/${auto.id}/orders/${auto.orderId}/timeline`, auto.owner)
      );
      expect(autoRows.find(x => x.kind === 'order.shipped')?.actorName).toBeUndefined();
    });

    it('a second call writes no second row and books no second parcel', async () => {
      const s = await processingShop();
      const first = await ship(s);
      const second = await ship(s);
      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
      expect(second.json.data.shipment.id).toBe(first.json.data.shipment.id);
      expect(await bookedRows(s)).toHaveLength(1);
      expect((await s.q(`SELECT id FROM shipments WHERE order_id = ?`, s.orderId)).length).toBe(1);
    });

    it('cancel then ship: the new booking is a real booking, so it writes its own row (one per booking)', async () => {
      const s = await processingShop();
      expect((await ship(s)).status).toBe(201);
      const cancel = await http(
        `/stores/${s.id}/orders/${s.orderId}/ship/cancel`,
        s.owner,
        'store_admin',
        {}
      );
      expect(cancel.status, cancel.text).toBe(200);
      expect(
        (await s.q(`SELECT status FROM shipments WHERE order_id = ?`, s.orderId))[0].status
      ).toBe('cancelled');
      const again = await ship(s);
      expect(again.status, again.text).toBe(201);
      expect(again.json.data.shipment.status).toBe('created');
      // two bookings, two rows; the cancelled shipment's row is reused, never a second parcel at the same time
      expect(await bookedRows(s)).toHaveLength(2);
      expect((await s.q(`SELECT id FROM shipments WHERE order_id = ?`, s.orderId)).length).toBe(1);
      // and a repeat press after the re-booking writes nothing more
      expect((await ship(s)).status).toBe(201);
      expect(await bookedRows(s)).toHaveLength(2);
    });

    it('a press while a booking is already in progress books nothing and writes no "booked" row', async () => {
      const s = await processingShop();
      expect((await ship(s)).status).toBe(201);
      // put the booking back to "being made right now" (a claim only 1 s old: the service re-books after 5 minutes)
      await s.q(
        `DELETE FROM audit_logs WHERE resource_id = ? AND action = 'shipment.booked'`,
        s.orderId
      );
      await s.q(
        `UPDATE shipments SET status = 'creating', updated_at = ? WHERE order_id = ?`,
        Date.now() - 1_000,
        s.orderId
      );
      const r = await ship(s);
      expect(r.status, r.text).toBe(201);
      expect(r.json.data.shipment.status).toBe('creating');
      expect(await bookedRows(s)).toHaveLength(0);
      expect((await s.q(`SELECT id FROM shipments WHERE order_id = ?`, s.orderId)).length).toBe(1);
      // the timeline credits nobody with "Order shipped" and has no booking line
      const rows = rowsOf(await http(`/stores/${s.id}/orders/${s.orderId}/timeline`, s.owner));
      expect(rows.filter(x => x.kind === 'shipment.booked')).toHaveLength(0);
    });

    it('two presses at once book once and write one row', async () => {
      const s = await processingShop();
      const [a, b] = await Promise.all([ship(s), ship(s)]);
      expect([a.status, b.status].filter(c => c === 201).length).toBeGreaterThanOrEqual(1);
      for (const r of [a, b]) expect([201, 409], r.text).toContain(r.status);
      expect(await bookedRows(s)).toHaveLength(1);
      expect((await s.q(`SELECT id FROM shipments WHERE order_id = ?`, s.orderId)).length).toBe(1);
    });

    it('an audit write that fails never fails or undoes the booking (the courier is already booked)', async () => {
      const s = await processingShop();
      await s.q(`DROP TABLE audit_logs`);
      const r = await ship(s);
      expect(r.status, r.text).toBe(201);
      expect(
        (await s.q(`SELECT status FROM shipments WHERE order_id = ?`, s.orderId))[0]
      ).toBeTruthy();
      expect((await s.q(`SELECT status FROM orders WHERE id = ?`, s.orderId))[0].status).toBe(
        'shipped'
      );
    });
  });

  describe('shipment history: a shopper gets our status, never the carrier free text', () => {
    const REMARK = 'Marked cancelled by the merchant (carrier did not cancel)';
    const withShipment = async () => {
      const s = await shop();
      await s.q(`UPDATE orders SET customer_id = 'cust-1' WHERE id = ?`, s.orderId);
      await s.q(
        `INSERT INTO shipments (id, store_id, order_id, carrier, tracking_number, status, status_history, pickup_address, delivery_address)
         VALUES (?, ?, ?, 'bosta', 'TRK1', 'in_transit', ?, '{}', '{}')`,
        crypto.randomUUID(),
        s.id,
        s.orderId,
        JSON.stringify([
          { status: 'created', timestamp: '2026-12-01T10:00:00.000Z', description: REMARK },
          {
            status: 'in_transit',
            timestamp: '2026-12-01T12:00:00.000Z',
            location: 'Hub 7 (internal sort code 44)',
            description: 'driver note: gate code 1234',
          },
        ])
      );
      return s;
    };

    it('order timeline: the shopper gets the status and time only; the merchant keeps the text', async () => {
      const s = await withShipment();
      const url = `/stores/${s.id}/orders/${s.orderId}/timeline`;
      const shopper = await http(url, 'cust-1', 'customer');
      expect(shopper.status).toBe(200);
      const ship = (shopper.json.data.timeline as any[]).filter(r => r.source === 'shipment');
      expect(ship.map(r => r.kind).sort()).toEqual(['shipment.created', 'shipment.in_transit']);
      expect(shopper.text).not.toContain(REMARK);
      expect(shopper.text).not.toContain('gate code');
      expect(shopper.text).not.toContain('Hub 7');
      const merchant = await http(url, s.owner);
      expect(merchant.text).toContain(REMARK);
      expect(merchant.text).toContain('Hub 7');
    });

    it('the customer tracking read returns the same history without the free text; the merchant still gets it', async () => {
      const s = await withShipment();
      const url = `/stores/public/${s.id}/orders/${s.orderId}/tracking`;
      const shopper = await http(url, 'cust-1', 'customer');
      expect(shopper.status).toBe(200);
      const hist = shopper.json.data.shipment.statusHistory as any[];
      expect(hist.map(h => h.status)).toEqual(['created', 'in_transit']);
      for (const h of hist) expect(Object.keys(h).sort()).toEqual(['status', 'timestamp']);
      expect(shopper.text).not.toContain(REMARK);
      expect(shopper.text).not.toContain('gate code');
      const merchant = await http(url, s.owner);
      expect(merchant.status).toBe(200);
      expect(merchant.text).toContain(REMARK);
    });
  });

  it('the return timeline: a failed assistant approval is not an event; a completed one shows once', async () => {
    const s = await shop();
    await assistant(s, 'return', s.returnId, 'return.rejected', 'intent');
    await assistant(s, 'return', s.returnId, 'return.rejected', 'failed', { error: 'no' });
    await assistant(s, 'return', s.returnId, 'return.approved', 'intent');
    await assistant(s, 'return', s.returnId, 'return.approved', 'completed');
    const r = await http(`/stores/${s.id}/returns/admin/${s.returnId}/timeline`, s.owner);
    expect(r.status, r.text).toBe(200);
    expect(r.json.data.timeline.map((x: { action: string }) => x.action)).toEqual([
      'return.approved',
    ]);
  });

  it('a typed-in order is still recognised by the real reader (new-order and first-order mails stay quiet)', async () => {
    const s = await shop();
    await writeLikeTheOrderRoutes(s, 'order.admin_created', {});
    expect(await orderNoNews({ id: s.orderId, createdAt: new Date() }, 86_400_000)).toBe(
      'typed_in'
    );
    const plain = await shop();
    expect(await orderNoNews({ id: plain.orderId, createdAt: new Date() }, 86_400_000)).toBeNull();
  });

  it('a super admin deleting a store: STORE_DELETED reaches the platform log even though the store is closed', async () => {
    const s = await shop();
    await s.q(
      `INSERT INTO do_flags (name, value) VALUES ('closed', 1) ON CONFLICT (name) DO UPDATE SET value = 1`
    );
    // the delete route's own audit call: no store named, inside that store's scope
    await runInStoreScope(s.id, () =>
      auditLog({
        action: 'STORE_DELETED',
        userId: 'super-1',
        resourceType: 'store',
        resourceId: s.id,
        details: { storeName: 'Shop' },
      })
    );
    const rows = (
      await e.PLATFORM_DB.prepare(
        `SELECT store_id FROM platform_audit_log WHERE action = 'STORE_DELETED' AND target_id = ?1`
      )
        .bind(s.id)
        .all<{ store_id: string | null }>()
    ).results;
    expect(rows).toHaveLength(1);
    expect(rows[0].store_id).toBeNull();
  });

  it('return timeline: rows written through the real audit write path come back', async () => {
    const s = await shop();
    // the real write: the cancel route's own audit call (it names the store)
    const c = await http(
      `/stores/${s.id}/returns/admin/${s.returnId}/cancel`,
      s.owner,
      'store_admin',
      { reason: 'customer changed their mind' }
    );
    expect(c.status, c.text).toBe(200);
    const r = await http(`/stores/${s.id}/returns/admin/${s.returnId}/timeline`, s.owner);
    expect(r.status, r.text).toBe(200);
    expect(r.json.data.timeline.map((x: { action: string }) => x.action)).toEqual([
      'return.cancelled',
    ]);
    // it lives in the store's own audit table, not the platform log
    expect(
      (await s.q(`SELECT action FROM audit_logs WHERE resource_id = ?`, s.returnId)).length
    ).toBe(1);
  });

  it('rows already filed store-less (before the fix) appear on the timeline, and only for the store that owns the resource', async () => {
    const a = await shop();
    const b = await shop();
    // the shipped writer: no store named, no store scope -> the platform log
    await auditLog({
      action: 'return.approved',
      userId: 'staff-1',
      resourceType: 'return',
      resourceId: a.returnId,
      details: { returnNumber: 'R1' },
    });
    expect(
      (
        await e.PLATFORM_DB.prepare('SELECT 1 FROM platform_audit_log WHERE target_id = ?1')
          .bind(a.returnId)
          .all()
      ).results.length
    ).toBe(1);
    const own = await http(`/stores/${a.id}/returns/admin/${a.returnId}/timeline`, a.owner);
    expect(own.status, own.text).toBe(200);
    expect(own.json.data.timeline.map((x: { action: string }) => x.action)).toEqual([
      'return.approved',
    ]);
    // store B names store A's return: not found, no rows
    const other = await http(`/stores/${b.id}/returns/admin/${a.returnId}/timeline`, b.owner);
    expect(other.status).toBe(404);
    // store B's own return shows nothing of A's
    const mine = await http(`/stores/${b.id}/returns/admin/${b.returnId}/timeline`, b.owner);
    expect(mine.json.data.timeline).toEqual([]);
  });
});
