/**
 * ONE role rule for a store's order workflow (first live Bosta order, 2026-12-14; reviewer findings on #1442).
 * This reads the REAL routers (the real route table, not source text): every route of the order status and of the
 * shipment lifecycle must carry `authorize(...ORDER_WORKFLOW_ROLES)`. A route added later and left on another list
 * turns this red; the few routes that are not the order workflow are listed below WITH the reason.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@api/middleware/auth', () => ({
  authenticate: (_req: any, _res: any, next: any) => next(),
  // the same tag the real `authorize` puts on its guard
  authorize: (...roles: string[]) =>
    Object.assign((_req: any, _res: any, next: any) => next(), { allowedRoles: [...roles] }),
  rejectImpersonated: (_req: any, _res: any, next: any) => next(),
  customerUserId: () => undefined,
}));
vi.mock('@api/middleware/store-access', () => ({
  requireStoreAccess: (_req: any, _res: any, next: any) => next(),
  checkStoreAccess: async () => ({ ok: true }),
}));
vi.mock('@api/middleware/customer-store-match', () => ({
  requireCustomerStoreMatch: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/middleware/feature-gate', () => ({
  requireFeature: () => (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/middleware/require-mfa', () => ({
  requireMfaEnrolled: (_req: any, _res: any, next: any) => next(),
  requireRecentLogin: () => (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,

  exportLimiter: (_q: any, _s: any, n: any) => n(),
  adminReadLimiter: (_q: any, _s: any, n: any) => n(),
  writeLimiter: (_q: any, _s: any, n: any) => n(),
  auditLog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@api/middleware/rbac', () => ({
  hasPermission: () => true,
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
}));
vi.mock('@api/lib/repo-factory', () => ({ storeDb: vi.fn(), storeRepo: vi.fn() }));
vi.mock('@api/services/order.service', () => ({
  OrderService: {},
  assertValidTransition: vi.fn(),
}));
vi.mock('@api/services/invoice.service', () => ({ InvoiceService: {} }));
vi.mock('@api/services/payment-providers/payment.factory', () => ({ PaymentService: {} }));
vi.mock('@api/services/shipping-carrier.service', () => ({ shippingCarrierService: {} }));
vi.mock('@api/services/cod-reconciliation.service', () => ({ codReconciliationService: {} }));
vi.mock('@api/lib/inngest/client', () => ({ inngest: { send: vi.fn() } }));
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/lib/public-cache', () => ({
  invalidateCached: vi.fn(),
  invalidateCachedPrefix: vi.fn(),
  invalidateStoreProductCaches: vi.fn(),
  invalidateCustomersCache: vi.fn(),
}));
vi.mock('exceljs', () => ({ default: class {} }));

import { ORDER_WORKFLOW_ROLES } from '@api/middleware/order-workflow-roles';

type Entry = { method: string; path: string; roles: string[][] };

function routes(router: any): Entry[] {
  return router.stack
    .filter((l: any) => l.route)
    .flatMap((l: any) =>
      Object.keys(l.route.methods).map(method => ({
        method,
        path: l.route.path as string,
        roles: l.route.stack
          .map((s: any) => s.handle?.allowedRoles as string[] | undefined)
          .filter((r: string[] | undefined): r is string[] => Array.isArray(r)),
      }))
    );
}

const usesWorkflowRoles = (e: Entry) =>
  e.roles.length > 0 &&
  e.roles.every(r => [...r].sort().join() === [...ORDER_WORKFLOW_ROLES].sort().join());

/** Shipping routes that are NOT the order workflow, each with the reason. Anything else must use the one rule. */
const NOT_WORKFLOW: Record<string, string> = {
  'get /:storeId/shipping-carriers/configs': 'carrier setup (owner / platform)',
  'get /:storeId/shipping-carriers/configs/:carrier': 'carrier setup',
  'put /:storeId/shipping-carriers/configs/:carrier': 'carrier setup',
  'delete /:storeId/shipping-carriers/configs/:carrier': 'carrier setup',
  'post /:storeId/shipping-carriers/test/:carrier': 'carrier setup: connection test',
  'post /:storeId/shipping-carriers/default/:carrier': 'carrier setup',
  'post /:storeId/shipping-carriers/webhook-secret/:carrier/rotate':
    'carrier setup: secret rotation',
  'get /:storeId/cod-reconciliation': 'finance read (COD statement)',
  'post /:storeId/cod-reconciliation/import': 'finance (COD statement import)',
  'post /:storeId/cod-reconciliation/batches/:entryId/undo': 'finance (COD statement undo)',
  'get /:storeId/shipments': 'shipment list read',
  'get /:storeId/shipments/:id': 'shipment detail read',
  'get /public/:storeId/orders/:orderId/tracking': 'public shopper tracking (no role)',
};

describe('one role rule for the order workflow (the real routers)', () => {
  it('PUT /:id/status uses the shared roles', async () => {
    const { default: orders } = await import('@api/routes/order.routes');
    const status = routes(orders).find(e => e.method === 'put' && e.path === '/:id/status');
    expect(status, 'PUT /:id/status not found').toBeTruthy();
    expect(usesWorkflowRoles(status!)).toBe(true);
  });

  it('no order route types the workflow role list by hand (every ["store_admin","staff"] guard is the constant)', async () => {
    const { default: orders } = await import('@api/routes/order.routes');
    const hand = routes(orders).filter(e =>
      e.roles.some(r => r.length === 2 && r.includes('store_admin') && r.includes('staff'))
    );
    expect(hand.filter(e => !usesWorkflowRoles(e))).toEqual([]);
    // the constant is the same array content, so the mock cannot tell a typed list from the constant: the source check does
    const src = require('node:fs').readFileSync(
      require('node:path').join(__dirname, '../../apps/api/src/routes/order.routes.ts'),
      'utf8'
    ) as string;
    expect(src).not.toMatch(/authorize\('store_admin', 'staff'\)/);
  });

  it('every shipment route is on the shared roles unless it is listed as not the workflow (with a reason)', async () => {
    const { default: shipping } = await import('@api/routes/shipping-carrier.routes');
    const all = routes(shipping);
    expect(all.length).toBeGreaterThan(20);
    const bad: string[] = [];
    for (const e of all) {
      const key = `${e.method} ${e.path}`;
      if (key in NOT_WORKFLOW) {
        // an exempt route must not silently be the workflow rule (it would not need the exemption)
        if (usesWorkflowRoles(e))
          bad.push(`${key}: listed as not-workflow but uses the workflow roles`);
      } else if (!usesWorkflowRoles(e)) {
        bad.push(`${key}: not on ORDER_WORKFLOW_ROLES and not listed in NOT_WORKFLOW`);
      }
    }
    expect(bad).toEqual([]);
    // every exemption still names a real route (a removed route must leave the list)
    const keys = new Set(all.map(e => `${e.method} ${e.path}`));
    expect(Object.keys(NOT_WORKFLOW).filter(k => !keys.has(k))).toEqual([]);
  });

  it('the lifecycle routes the reviewer named are on the rule: label, pickup, pickup slots, tracking refresh', async () => {
    const { default: shipping } = await import('@api/routes/shipping-carrier.routes');
    const all = routes(shipping);
    for (const key of [
      'get /:storeId/shipments/:id/label',
      'get /:storeId/shipments/:id/pickup',
      'get /:storeId/shipments/:id/pickup/windows',
      'post /:storeId/shipments/:id/track',
    ]) {
      const e = all.find(x => `${x.method} ${x.path}` === key);
      expect(e, key).toBeTruthy();
      expect(usesWorkflowRoles(e!), key).toBe(true);
    }
  });
});
