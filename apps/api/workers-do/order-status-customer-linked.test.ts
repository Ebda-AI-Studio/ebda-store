import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

// Production P1: every status change of an order linked to a signed-in customer answered 500 although the status WAS saved.
// advanceOnDo built its answer with `prisma.customer.findFirst` (Postgres is removed from the Worker), AFTER the commit and
// after the fan-out event was sent. Guest orders (no customerId) never took that read, which is why only they answered 200.
// Real StoreDO + real D1 directory + the real OrderService; only the queue client and the socket are replaced.
const sentEvents = vi.hoisted(() => ({ names: [] as string[] }));
vi.mock('../src/lib/inngest/client', () => ({
  inngest: {
    send: vi.fn(async (e: { name: string }) => {
      sentEvents.names.push(e.name);
    }),
    createFunction: () => ({}),
  },
}));
vi.mock('../src/services/socket.service', () => ({
  socketService: { orderStatusNotification: vi.fn() },
}));

import '../src/lib/store-scope-resolver';
import { OrderService } from '../src/services/order.service';

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const STORE = 'cust-linked-store';

async function orderFor(customerId: string | undefined, n: number) {
  const stub = e.STORE_DO.get(e.STORE_DO.idFromName(STORE));
  const a = (await stub.moneyOp(
    STORE,
    'createOrder',
    encodeRpc({
      lines: [{ productId: 'p1', quantity: 1 }],
      paymentMethod: 'cod',
      ...(customerId ? { customerId } : {}),
      shippingAddress: { firstName: 'A', lastName: `B${n}`, phone: '01000000001' },
    })
  )) as Answer;
  if (!a.ok) throw new Error(`seed refused ${a.code}`);
  return decodeRpc<{ orderId: string }>(a.json).orderId;
}

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never).catch(
    () => undefined
  );
  const now = Date.now();
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, 'S', ?1, 'owner', 'do', 'active', ?2, ?2)"
  )
    .bind(STORE, now)
    .run();
  await e.STORE_DO.get(e.STORE_DO.idFromName(STORE)).seed({
    store: { id: STORE, slug: STORE, name: STORE, currency: 'EGP', createdAt: now, updatedAt: now },
    products: [
      {
        id: 'p1',
        storeId: STORE,
        name: 'Widget',
        slug: 'widget',
        price: 1000,
        inventory: 100,
        status: 'active',
        hasVariants: false,
        createdAt: now,
        updatedAt: now,
      },
    ],
  });
});

describe('OrderService.updateStatus on a DO store, order linked to a customer', () => {
  it('confirmed, processing, shipped, delivered each answer with the saved order, never an error', async () => {
    const orderId = await orderFor('customer-1', 1);
    for (const status of ['confirmed', 'processing', 'shipped', 'delivered'] as const) {
      sentEvents.names.length = 0;
      const out = (await OrderService.updateStatus(STORE, orderId, status)) as { status: string };
      expect(out.status).toBe(status);
      // the fan-out was enqueued before the answer was built: nothing is lost when the answer is decorated
      expect(sentEvents.names).toContain('order/status-changed');
    }
  });

  it('cancelled answers for a customer-linked order too (refunded reads no customer: refundOnDo)', async () => {
    const a = await orderFor('customer-1', 2);
    expect(
      ((await OrderService.updateStatus(STORE, a, 'cancelled')) as { status: string }).status
    ).toBe('cancelled');
  });

  it('a guest order still answers', async () => {
    const orderId = await orderFor(undefined, 4);
    const out = (await OrderService.updateStatus(STORE, orderId, 'confirmed')) as {
      status: string;
    };
    expect(out.status).toBe('confirmed');
  });
});
