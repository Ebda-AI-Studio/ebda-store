/**
 * PR 733 review fixes.
 *  1. A phone/admin order takes stock, so it busts the product caches after commit exactly like checkout does
 *     (otherwise the storefront and admin lists keep showing a sold-out item in stock). Both backends.
 *  2. `getById` loads the warehouse allocations (ids, codes, per-warehouse quantities) for store viewers only;
 *     a shopper-facing read never queries them.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  bust: vi.fn(async () => undefined),
  repoCalls: [] as Array<{ model: string; fn: string; args: unknown }>,
}));

vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<object>()),
  prisma: {},
}));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/lib/public-cache', async importOriginal => ({
  ...(await importOriginal<object>()),
  invalidateStoreProductCachesAfterOrder: h.bust,
}));
vi.mock('@api/lib/after-tenant-commit', () => ({ deferAfterTenantCommit: vi.fn() }));
vi.mock('@api/services/plan-limit.service', () => ({
  assertOrderAllowed: vi.fn(),
  noteOrderCreated: vi.fn(),
}));
vi.mock('@api/middleware/security', async importOriginal => ({
  ...(await importOriginal<object>()),
  auditLog: vi.fn(async () => undefined),
}));
vi.mock('@api/lib/customer-directory', async importOriginal => ({
  ...(await importOriginal<object>()),
  customerRows: async () => [],
}));
vi.mock('@api/services/price-resolver.service', async importOriginal => ({
  ...(await importOriginal<object>()),
  wholesaleEntitledUncached: async () => false,
}));

const STORE = '11111111-1111-4111-8111-111111111111';
const ORDER_ROW = {
  id: 'o1',
  orderNumber: 'EB-1',
  customerId: null,
  status: 'pending',
  paymentStatus: 'unpaid',
  items: [],
  payments: [],
};
const model = (name: string) =>
  new Proxy(
    {},
    {
      get: (_t, fn: string) => async (args: unknown) => {
        h.repoCalls.push({ model: name, fn, args });
        return fn === 'findMany' ? [] : ORDER_ROW;
      },
    }
  );
const db = new Proxy({}, { get: (_t, m: string) => model(m) });

vi.mock('@api/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<object>()),
  storeDb: async () => db,
  storeRepo: async () => ({ backend: 'pg', db, writer: db }),
  storeMoney: async () => ({
    createAdminOrder: async () => ({
      orderId: 'o1',
      orderNumber: 'EB-1',
      total: 5000,
      discount: 0,
      stockOverridden: false,
    }),
  }),
}));

beforeEach(() => {
  h.bust.mockClear();
  h.repoCalls.length = 0;
});

describe('createAdminOrder busts the product caches after the commit (DO store)', () => {
  it('calls the post-order cache invalidation for the store', async () => {
    const { OrderService } = await import('@api/services/order.service');
    await OrderService.createAdminOrder(
      STORE,
      'admin-1',
      {
        shippingAddress: { city: 'Cairo' },
        items: [{ productId: '22222222-2222-4222-8222-222222222222', quantity: 1 }],
      },
      { role: 'store_admin' }
    );
    expect(h.bust).toHaveBeenCalledWith(STORE);
  });
});

describe('getById loads warehouse allocations for store viewers only', () => {
  const allocReads = () =>
    h.repoCalls.filter(
      c =>
        c.model === 'orderEvent' &&
        (c.args as { where?: { toStatus?: string } }).where?.toStatus === 'warehouse_allocated'
    );

  it('a shopper-facing read (no flag) never queries the allocations', async () => {
    const { OrderService } = await import('@api/services/order.service');
    await OrderService.getById(STORE, 'o1');
    expect(allocReads()).toHaveLength(0);
  });

  it('a store viewer read queries them', async () => {
    const { OrderService } = await import('@api/services/order.service');
    await OrderService.getById(STORE, 'o1', { withWarehouseAllocations: true });
    expect(allocReads()).toHaveLength(1);
  });
});
