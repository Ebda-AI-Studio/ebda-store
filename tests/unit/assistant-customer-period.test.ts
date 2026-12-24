/**
 * "Who is my best customer this month?": the customer list takes a period. It counts with the Customers page's own rule (orders placed in the
 * window, net of refunds given, unpaid cash on delivery included), so for the same orders both show the same number.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  orderFindMany: vi.fn(),
  userFindMany: vi.fn(),
  payFindMany: vi.fn(),
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: vi.fn(async () => ({
    order: { findMany: h.orderFindMany },
    return: { findMany: vi.fn(async () => []), groupBy: vi.fn(async () => []) },
    payment: { findMany: h.payFindMany, groupBy: vi.fn(async () => []) },
    orderEvent: { findMany: vi.fn(async () => []) },
    walletTransaction: { findMany: vi.fn(async () => []) },
    customerRfmSnapshot: { findMany: vi.fn(async () => []) },
  })),
  storeRepo: vi.fn(async () => ({ backend: 'pg' })),
  storeSmartLayer: vi.fn(),
}));
vi.mock('@ebda/database', async importOriginal => {
  const actual = await importOriginal<typeof import('@ebda/database')>();
  return {
    ...actual,
    currentStoreId: () => '11111111-1111-4111-8111-111111111111',
    prisma: { user: { findMany: h.userFindMany } },
  };
});
vi.mock('@api/lib/public-cache', async importOriginal => ({
  ...(await importOriginal<object>()),
  getCached: async (_k: string, _t: number, load: () => unknown) => load(),
}));
vi.mock('@api/lib/store-scoped-read', () => ({
  readInStoreContext: async (_s: string, fn: () => unknown) => fn(),
  runInStoreTenantContext: async (_s: string, fn: () => unknown) => fn(),
}));
vi.mock('@api/cf/bindings', () => ({
  cfBindings: () => undefined,
  cfWaitUntil: () => undefined,
}));
vi.mock('@api/lib/search/embedding-provider', () => ({ getEmbeddingProvider: () => null }));

import type { TurnCtx } from '@ebda/shared/smart-layer';
import { callMerchantRead } from '@api/smart-layer/merchant-read';
import { loadStoreRegistry, storeRegistry } from '@api/smart-layer/registry';
import { readTools } from '@api/smart-layer/tools/read.tools';

await loadStoreRegistry();
const S = '11111111-1111-4111-8111-111111111111';
const store = { id: S, name: 'n', slug: 's', currency: 'EGP', domain: null };
const who = { storeId: S, userId: 'u', role: 'store_admin' };

const order = (
  id: string,
  createdAt: string,
  total: number,
  email: string,
  phone: string,
  more: { status?: string; paymentStatus?: string; name?: string } = {}
) => ({
  id,
  customerId: null,
  orderNumber: id,
  total,
  status: more.status ?? 'delivered',
  paymentStatus: more.paymentStatus ?? 'paid',
  createdAt: new Date(createdAt),
  shippingAddress: { firstName: more.name ?? email[0], email, phone, address1: '5 Secret St' },
  payments: [],
  customer: null,
  items: [],
});

const ORDERS = [
  // Mona: 100.00 in December with 30.00 given back, plus unpaid cash on delivery 20.00
  order('a', '2026-12-05T10:00:00Z', 10000, 'mona@x.eg', '+201000000001', { name: 'Mona' }),
  order('b', '2026-12-06T10:00:00Z', 2000, 'mona@x.eg', '+201000000001', {
    name: 'Mona',
    status: 'pending',
    paymentStatus: 'unpaid',
  }),
  // a much bigger November order: outside the window
  order('c', '2026-11-05T10:00:00Z', 900000, 'ali@x.eg', '+201000000002', { name: 'Ali' }),
  order('d', '2026-12-07T10:00:00Z', 500, 'ali@x.eg', '+201000000002', { name: 'Ali' }),
  // cancelled only: no sales in the window
  order('e', '2026-12-08T10:00:00Z', 700000, 'cy@x.eg', '+201000000003', { status: 'cancelled' }),
  // Sara under two emails, joined only by a NOVEMBER order: one row on the Customers page, so one row here
  order('f', '2026-12-09T10:00:00Z', 300, 'sara@x.eg', '+201000000004', { name: 'Sara' }),
  order('g', '2026-12-10T10:00:00Z', 400, 'sara2@x.eg', '+201000000005', { name: 'Sara' }),
  order('j', '2026-11-10T10:00:00Z', 100, 'sara@x.eg', '+201000000005', { name: 'Sara' }),
];

beforeEach(() => {
  vi.clearAllMocks();
  h.userFindMany.mockResolvedValue([]);
  h.payFindMany.mockImplementation(async ({ where }) =>
    (where.orderId?.in ?? []).includes('a') ? [{ orderId: 'a', refundedAmount: 3000 }] : []
  );
  h.orderFindMany.mockImplementation(async ({ where }) => {
    const c = where.createdAt as { gte: Date; lte: Date } | undefined;
    return ORDERS.filter(o => !c || (o.createdAt >= c.gte && o.createdAt <= c.lte)).sort(
      (x, y) => y.createdAt.getTime() - x.createdAt.getTime()
    );
  });
});

const tool = () =>
  readTools({
    registry: storeRegistry(),
    read: (ctx: TurnCtx, name, args) => callMerchantRead(who, name, args, { store }),
  } as never).find(t => t.name === 'list_customers')!;

describe('the customer list for a period', () => {
  const ctx = { ...who, locale: 'en', now: Date.parse('2026-12-22T09:00:00Z') } as never as TurnCtx;

  it('counts this month only, net of refunds, unpaid cash on delivery included', async () => {
    const out = (await tool().read!(ctx, { period: 'this_month' } as never)) as {
      customersWithSales: number;
      totalCustomers?: number;
      window: { period: string };
      customers: Array<{ name: string; totalSpent: string }>;
    };
    expect(out.window.period).toBe('this_month');
    expect(out.customers.map(c => [c.name, c.totalSpent])).toEqual([
      ['Mona', '90 EGP'],
      ['Sara', '7 EGP'],
      ['Ali', '5 EGP'],
    ]);
    expect(out.customersWithSales).toBe(3);
    // the store-wide customer count is not this list's number
    expect(out.totalCustomers).toBeUndefined();
  });

  it('asks the store for its own orders of the Cairo window, and answers with no phone, email or address', async () => {
    const out = await tool().read!(ctx, { from: '2026-12-01', to: '2026-12-31' } as never);
    expect(h.orderFindMany.mock.calls.map(c => c[0].where)).toContainEqual({
      storeId: S,
      deletedAt: null,
      // Cairo is UTC+2 in December
      createdAt: {
        gte: new Date('2026-11-30T22:00:00.000Z'),
        lte: new Date('2026-12-31T21:59:59.999Z'),
      },
    });
    expect(JSON.stringify(out)).not.toMatch(/\+20|@|Secret St/);
  });

  it('refuses an end date with no start, never answers it with the all-time list', async () => {
    await expect(tool().read!(ctx, { to: '2026-12-31' } as never)).rejects.toThrow();
  });

  it('refuses a search with a period, never drops one of them silently', async () => {
    await expect(
      tool().read!(ctx, { period: 'this_month', query: 'Mona' } as never)
    ).rejects.toThrow();
  });
});
