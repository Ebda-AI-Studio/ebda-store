/**
 * The merchant's webhook on a Durable Object store: saving the SAME status again (a double click, a retried request) is one
 * event, and a real second shipment is another. Real status writes and real payload reads; the key is what deliveries dedupe on.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DoStores } from '../helpers/multi-store-do';

const h = vi.hoisted(() => ({ repo: (_id: string): unknown => null }));
vi.mock('../../apps/api/src/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<object>()),
  storeRepo: async (id: string) => h.repo(id),
}));
vi.mock('../../apps/api/src/lib/jobs/store-db', async importOriginal => ({
  ...(await importOriginal<object>()),
  customersById: async () => new Map(),
}));

import { buildFanoutEvents } from '../../apps/api/src/services/webhook-events';

const worlds = new DoStores();
h.repo = id => worlds.get(id).repo;

afterEach(() => vi.useRealTimers());

describe('order.status_changed key (Durable Object store)', () => {
  it('the same status saved twice keeps the key; a later real shipment gets its own', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const at = (minutes: number) =>
      vi.setSystemTime(new Date(Date.parse('2026-12-01T10:00:00Z') + minutes * 60_000));
    at(0);
    const id = crypto.randomUUID();
    const w = worlds.add(id, { money: true });
    w.seedProfile({ name: 's', slug: 'resave', ownerId: crypto.randomUUID() });
    w.sqlite.exec(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status, cost_price) VALUES ('p1', '${id}', 'Widget', 'widget', 1000, 10, 'active', 400)`
    );
    const { orderId } = await w.money!.createOrder({
      lines: [{ productId: 'p1', quantity: 1 }],
      shippingAddress: {
        firstName: 'Mona',
        lastName: 'Adel',
        phone: '+201012345678',
        address1: '5 Nile Corniche',
        city: 'Giza',
        state: 'Giza',
        country: 'EG',
      },
      paymentMethod: 'cod',
    } as never);
    /** Save the status, then build the webhook event the way the queue does for that write. */
    const save = async (status: string, minutes: number) => {
      at(minutes);
      const r = (await w.money!.orderStatus({ orderId, status })) as { requestedAt: number };
      const events = await buildFanoutEvents(
        id,
        'order/status-changed',
        { orderId, status, requestedAt: new Date(r.requestedAt).toISOString() },
        'x'
      );
      return events[0]?.dedupeKey;
    };
    await save('confirmed', 1);
    const first = await save('shipped', 2);
    expect(await save('shipped', 3)).toBe(first);
    await save('processing', 4);
    expect(await save('shipped', 5)).not.toBe(first);
  });
});
