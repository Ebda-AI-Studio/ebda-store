/**
 * The order-specific cancel chip (register row 3673 part 2). The `order.cancel` screen is `/stores/[id]/orders/[orderId]`: a chip for it is kept
 * only for ONE order of the turn that the cancel tool's own checks would accept (read-only, scoped to the store), and its path carries that id.
 * Paid or disputed, delivered/cancelled/refunded, another store's order, no order and several orders all get no cancel chip.
 * Also pins which path the wrong «Backorders» chip came from: the off-change note maps a cancel request to the cancel screen, never to Backorders.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Segment, TurnCtx, ToolSpec } from '@ebda/shared/smart-layer';

const m = vi.hoisted(() => ({
  orders: new Map<string, Record<string, unknown>>(),
}));
vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/lib/definer', () => ({ insertAuditLog: vi.fn() }));
vi.mock('@api/middleware/security', () => ({ auditLog: vi.fn(async () => undefined) }));
vi.mock('@api/services/feature.service', () => ({
  featureService: { isFeatureEnabled: vi.fn() },
}));
vi.mock('@api/lib/store-scoped-read', () => ({
  readInStoreContext: async (_s: string, fn: () => unknown) => fn(),
  runInStoreTenantContext: async (_s: string, fn: () => unknown) => fn(),
}));
vi.mock('@api/smart-layer/product-lookup', () => ({ productById: async () => undefined }));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: async () => ({ shipment: { findFirst: async () => null } }),
  storeSmartLayer: vi.fn(),
  storeRepo: vi.fn(),
}));
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => undefined }));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn(async () => true) }));
vi.mock('@api/services/ai.service', () => ({ recordUsage: vi.fn(async () => undefined) }));
// the order service reads ONE store's orders only, like the real tenant-scoped service: another store's id is "not found"
vi.mock('@api/services/order.service', async () => ({
  OrderService: {
    getById: async (storeId: string, id: string) => {
      const o = m.orders.get(`${storeId}/${id}`);
      if (!o) throw new Error('Order not found');
      return o;
    },
  },
  assertValidTransition: (await import('@api/services/order-status-machine')).assertValidTransition,
}));

import {
  cancelBlock,
  cancellableOrder,
  fillCancelChip,
  orderIdsOfTurn,
} from '@api/smart-layer/cancel-chip';
import { restrictScreens } from '@api/smart-layer/ai-guard';
import { withOffChangeNote } from '@api/smart-layer/off-change-note';
import { ordersTools } from '@api/smart-layer/tools/orders.tools';
import { loadStoreRegistry, storeRegistry } from '@api/smart-layer/registry';
import { rankScreens } from '@api/smart-layer/screen-rank';

await loadStoreRegistry();

const ID = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
beforeEach(() => m.orders.clear()); // one test's seeded order must never answer another's
const seed = (storeId: string, id: string, status: string, paymentStatus: string) =>
  m.orders.set(`${storeId}/${id}`, { id, status, paymentStatus });

describe("cancellableOrder: the cancel tool's own checks, read-only and store-scoped", () => {
  it('a pending unpaid order of this store is cancellable', async () => {
    seed('S1', ID, 'pending', 'unpaid');
    expect(await cancellableOrder('S1', [ID])).toBe(ID);
  });

  it.each(['paid', 'disputed'])(
    'a %s order gets no cancel chip (refund or returns flow)',
    async pay => {
      seed('S1', ID, 'confirmed', pay);
      expect(await cancellableOrder('S1', [ID])).toBeNull();
    }
  );

  it.each(['delivered', 'cancelled', 'refunded'])(
    'a %s order cannot move to cancelled: no chip',
    async st => {
      seed('S1', ID, st, 'unpaid');
      expect(await cancellableOrder('S1', [ID])).toBeNull();
    }
  );

  it('a shipped order follows the state machine (return to origin is allowed): chip', async () => {
    seed('S1', ID, 'shipped', 'unpaid');
    expect(await cancellableOrder('S1', [ID])).toBe(ID);
  });

  it("another store's order is not found: no chip", async () => {
    seed('S2', ID, 'pending', 'unpaid');
    expect(await cancellableOrder('S1', [ID])).toBeNull();
    expect(await cancellableOrder('S2', [ID])).toBe(ID);
  });

  it('no order, or several orders, in the turn: no chip', async () => {
    seed('S1', ID, 'pending', 'unpaid');
    seed('S1', ID2, 'pending', 'unpaid');
    expect(await cancellableOrder('S1', [])).toBeNull();
    expect(await cancellableOrder('S1', [ID, ID2])).toBeNull();
  });
});

describe('the check matches the real cancel tool for every status and payment state', () => {
  const cancel = ordersTools().find(t => t.name === 'order_cancel') as ToolSpec & {
    describe: (c: TurnCtx, a: unknown, st: unknown) => unknown;
  };
  const STATUSES = [
    'awaiting_payment_confirmation',
    'pending',
    'confirmed',
    'processing',
    'shipped',
    'delivered',
    'cancelled',
    'refunded',
  ];
  const PAYMENTS = ['unpaid', 'paid', 'disputed', 'refunded', 'failed'];
  it.each(STATUSES.flatMap(s => PAYMENTS.map(p => [s, p] as const)))(
    '%s / %s',
    async (status, paymentStatus) => {
      let tool = true;
      m.orders.set(`S1/${ID}`, {
        id: ID,
        orderNumber: 'ORD-1',
        status,
        paymentStatus,
        total: 100,
        payments: [],
      });
      try {
        await cancel.preview!(
          { storeId: 'S1', locale: 'en', role: 'store_admin', userId: 'U1' } as TurnCtx,
          { orderId: ID }
        );
      } catch {
        tool = false;
      }
      // an already cancelled order passes the tool's own state check (same status = no move), but offering to cancel it again is noise: no chip
      expect(cancelBlock({ status, paymentStatus }) === null).toBe(
        status === 'cancelled' ? false : tool
      );
    }
  );
});

describe('the order id of the turn', () => {
  const tool = (content: unknown) => ({ role: 'tool', content: JSON.stringify(content) });
  it('one order read gives one id; a list of orders gives several', () => {
    expect(orderIdsOfTurn([tool({ id: ID, orderNumber: 'ORD-1', status: 'pending' })])).toEqual([
      ID,
    ]);
    expect(
      orderIdsOfTurn([
        tool({ id: ID, orderNumber: 'ORD-1' }),
        tool({ id: ID2, orderNumber: 'ORD-2' }),
      ])
    ).toEqual([ID, ID2]);
  });
  it('a tool result that is not an order (no order number) gives none', () => {
    expect(orderIdsOfTurn([tool({ id: ID, title: 'a product' })])).toEqual([]);
  });
});

describe('fillCancelChip', () => {
  const chip: Segment = {
    kind: 'cap',
    capabilityId: 'order.cancel',
    label: 'Cancel an order',
    appPath: '/stores/[id]/orders/[orderId]',
  };
  const other: Segment = {
    kind: 'cap',
    capabilityId: 'order.list-detail',
    label: 'Orders',
    appPath: '/stores/[id]/orders',
  };
  it('puts the order id into the cancel chip path', () => {
    expect(fillCancelChip([chip, other], ID)).toEqual([
      { ...chip, appPath: `/stores/[id]/orders/${ID}` },
      other,
    ]);
  });
  it('removes the cancel chip when no order was resolved, and leaves other chips', () => {
    expect(fillCancelChip([{ kind: 'text', text: 'x' }, chip, other], undefined)).toEqual([
      { kind: 'text', text: 'x' },
      other,
    ]);
  });
});

describe('the guard keeps the cancel chip only for a cancellable order', () => {
  const inputs = {
    messages: [
      { role: 'tool', content: '{"capabilityId":"order.cancel"}' },
      { role: 'tool', content: JSON.stringify({ id: ID, orderNumber: 'ORD-1' }) },
    ],
  };
  const text = 'You can cancel it here: [[cap:order.cancel]]';

  it('not cancellable: the chip is removed', async () => {
    const out = await restrictScreens(text, inputs, { cancelOrder: async () => null });
    expect(out).not.toContain('[[cap:order.cancel]]');
  });

  it('cancellable: the chip stays and the route is told which order', async () => {
    const seen: string[] = [];
    const out = await restrictScreens(text, inputs, {
      cancelOrder: async ids => (ids[0] === ID ? ID : null),
      onCancelChip: id => seen.push(id),
    });
    expect(out).toContain('[[cap:order.cancel]]');
    expect(seen).toEqual([ID]);
  });
});

describe('where the wrong «Backorders» chip came from (row 3673)', () => {
  const registry = storeRegistry();
  const cancelTool = ordersTools().find(t => t.name === 'order_cancel')!;
  const reply = { status: 'answered', segments: [] as Segment[], previews: [] as unknown[] };

  it('the off-change note, with the cancel tool off, names the cancel screen, never Backorders', () => {
    const out = withOffChangeNote(
      reply,
      'cancel order 1042',
      'en',
      [cancelTool],
      () => false,
      registry
    );
    const caps = out.segments.filter(
      (s): s is Extract<Segment, { kind: 'cap' }> => s.kind === 'cap'
    );
    expect(caps.map(c => c.capabilityId)).toEqual(['order.cancel']);
  });

  it('with the cancel tool on there is no note at all', () => {
    const out = withOffChangeNote(
      reply,
      'cancel order 1042',
      'en',
      [cancelTool],
      () => true,
      registry
    );
    expect(out.segments).toEqual([]);
  });

  it('so the Backorders chip came from the show-me-where ranking, which no longer returns it', () => {
    const live = [...registry.caps.values()].filter(c => c.status === 'live');
    expect(rankScreens('Cancel order', live).map(c => c.id)).not.toContain('inventory.backorders');
  });
});
