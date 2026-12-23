/**
 * Super-admin views read the newest 500 stores at a time. With one store more, a product lookup must still
 * find the oldest store's product, and an order export must say it does not hold every store.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  stores: 0,
  orders: 0,
  sheet: [] as Array<{ orderNumber?: string }>,
}));

vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<object>()),
  acrossStores: async () => [],
  // the real one opens a tenant transaction per store
  acrossStoresFlat: async (fn: (id: string) => Promise<unknown[]>, opts: { storeIds: string[] }) =>
    (await Promise.all(opts.storeIds.map(fn))).flat(),
}));
vi.mock('@api/lib/exports/xlsx', () => ({
  streamXlsxResponse: async (_res: unknown, opts: { rows: Array<{ orderNumber?: string }> }) => {
    h.sheet = opts.rows;
  },
}));

vi.mock('@api/lib/logger', () => ({
  default: { warn: vi.fn(), debug: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock('@api/lib/platform-hub', async importOriginal => ({
  ...(await importOriginal<object>()),
  hubOnD1: async () => true,
  hubFanoutStoreIds: async (_owner?: string, _only?: string[], offset = 0) => ({
    ids: Array.from(
      { length: Math.max(0, Math.min(h.stores - offset, 500)) },
      (_, i) => `s${offset + i}`
    ),
    truncated: h.stores - offset > 500,
  }),
  hubFanout: async (ids: string[], fn: (id: string) => Promise<unknown>) =>
    Promise.all(ids.map(async storeId => ({ storeId, value: await fn(storeId) }))),
  hubStorePage: async () => ({ rows: [], total: 0 }),
  hubStoresById: async () => [],
  hubAccountIds: async () => ({ ids: [] }),
  hubOwners: async () => new Map(),
}));
// the dashboard and AI usage answers, with no store holding any rows
vi.mock('@api/lib/cross-store', async importOriginal => ({
  ...(await importOriginal<object>()),
  pageAcrossStores: async () => ({ rows: [], total: 0 }),
}));
vi.mock('@api/lib/platform-lists', async importOriginal => ({
  ...(await importOriginal<object>()),
  firstRealStoreIds: async () => new Set<string>(),
}));
vi.mock('@api/services/platform/cutover', async importOriginal => ({
  ...(await importOriginal<object>()),
  platformFamilyOnD1: async () => false,
}));
vi.mock('@api/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<object>()),
  // only the oldest of the 501 stores has the product; `h.orders` orders are all in the first store
  storeDb: async (storeId: string) => ({
    product: { findUnique: async () => (storeId === 's500' ? { id: 'p1' } : null) },
    order: {
      findMany: async ({ take }: { take: number }) =>
        storeId === 's0'
          ? Array.from({ length: Math.min(h.orders, take) }, (_, i) => ({
              orderNumber: `o${i}`,
              storeId,
              total: 0,
              shippingAddress: null,
              createdAt: new Date(0),
            }))
          : [],
    },
  }),
}));
vi.mock('@api/middleware/security', async importOriginal => ({
  ...(await importOriginal<object>()),
  auditLog: vi.fn(async () => undefined),
}));

const routes = await import('@api/routes/admin.routes');

const exportCsv = async () => {
  type Layer = { route?: { path: string; stack: Array<{ handle: (...a: unknown[]) => unknown }> } };
  const stack = (routes.default as unknown as { stack: Layer[] }).stack;
  const handler = stack.find(l => l.route?.path === '/export/orders')!.route!.stack.at(-1)!.handle;
  let body = '';
  const res = {
    setHeader: () => undefined,
    write: (s: string) => void (body += s),
    end: () => undefined,
  };
  const next = vi.fn();
  await handler({ query: {}, user: { userId: 'u1' }, headers: {} }, res, next);
  expect(next).not.toHaveBeenCalled();
  return body;
};

/** The order numbers and notes handed to the workbook. */
const exportXlsx = async () => {
  type Layer = { route?: { path: string; stack: Array<{ handle: (...a: unknown[]) => unknown }> } };
  const stack = (routes.default as unknown as { stack: Layer[] }).stack;
  const handler = stack
    .find(l => l.route?.path === '/export/orders.xlsx')!
    .route!.stack.at(-1)!.handle;
  const next = vi.fn();
  await handler({ query: {}, user: { userId: 'u1' }, headers: {} }, {}, next);
  expect(next).not.toHaveBeenCalled();
  return h.sheet.map(r => r.orderNumber ?? '');
};

beforeEach(() => {
  h.stores = 501;
  h.orders = 0;
  h.sheet = [];
});

describe('super-admin views past 500 stores', () => {
  it('finds the product of the 501st store', async () => {
    await expect(routes.findProductStoreOnHub('p1')).resolves.toBe('s500');
  });

  it('the order export says not all stores are in it', async () => {
    expect(await exportCsv()).toContain('NOTE: not all stores are included');
  });

  it('and says nothing at exactly 500', async () => {
    h.stores = 500;
    expect(await exportCsv()).not.toContain('NOTE');
  });

  it.each([
    ['/dashboard', (d: { stats: object }) => d.stats],
    ['/super-admin/ai-usage/summary', (d: { platform: object }) => d.platform],
  ])('%s says its totals are partial, and not at exactly 500', async (path, totals) => {
    type Layer = {
      route?: { path: string; stack: Array<{ handle: (...a: unknown[]) => unknown }> };
    };
    const stack = (routes.default as unknown as { stack: Layer[] }).stack;
    const handler = stack.find(l => l.route?.path === path)!.route!.stack.at(-1)!.handle;
    const answer = async () => {
      let data: unknown;
      const res = { json: (b: { data: unknown }) => void (data = b.data) };
      const next = vi.fn();
      await handler({ query: {}, user: { userId: 'u1', role: 'super_admin' } }, res, next);
      expect(next).not.toHaveBeenCalled();
      return totals(data as never) as { storesTruncated?: boolean };
    };
    expect((await answer()).storesTruncated).toBe(true);
    h.stores = 500;
    expect((await answer()).storesTruncated).toBeUndefined();
  });

  it('the Excel export says so too, and not at exactly 500', async () => {
    expect((await exportXlsx()).join()).toContain('NOTE: not all stores are included');
    h.stores = 500;
    expect((await exportXlsx()).join()).not.toContain('NOTE');
  });

  it('the Excel export says when one store has more than 50,000 orders', async () => {
    h.stores = 1;
    h.orders = 50001;
    const numbers = await exportXlsx();
    expect(numbers).toHaveLength(50001); // 50,000 orders and the note
    expect(numbers.at(-1)).toContain('NOTE: not all orders are included');
    h.orders = 50000;
    expect((await exportXlsx()).join()).not.toContain('NOTE');
  });
});
