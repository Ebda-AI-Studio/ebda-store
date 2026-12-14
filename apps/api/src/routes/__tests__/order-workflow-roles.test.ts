import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { authorize } from '../../middleware/auth';
import { hasPermission, type Role } from '../../middleware/rbac';
import { ORDER_WORKFLOW_ROLES } from '../../middleware/order-workflow-roles';

// First live Bosta order (2026-12-14): a super admin could book a shipment but got 403 on
// "Confirm order". Status changes and shipment booking must run on ONE role rule.
const read = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');

function routeBlock(src: string, method: string, path: string): string {
  const start = src.indexOf(`router.${method}(\n  '${path}'`);
  expect(start, `${method} ${path} not found`).toBeGreaterThan(-1);
  return src.slice(start, src.indexOf('async (req', start));
}

describe('order workflow roles: one rule for status and shipment', () => {
  it('the rule is the merchant side only: never super_admin or customer', () => {
    expect([...ORDER_WORKFLOW_ROLES].sort()).toEqual(['staff', 'store_admin']);
    for (const role of ORDER_WORKFLOW_ROLES)
      expect(hasPermission(role as Role, 'orders:manage')).toBe(true);
  });

  it('authorize(...ORDER_WORKFLOW_ROLES) lets staff + store_admin through and refuses super_admin', () => {
    const guard = authorize(...ORDER_WORKFLOW_ROLES);
    const run = (role: string) => {
      let nexted = false;
      try {
        guard({ user: { role } } as never, {} as never, () => {
          nexted = true;
        });
      } catch {
        return false;
      }
      return nexted;
    };
    expect(run('store_admin')).toBe(true);
    expect(run('staff')).toBe(true);
    expect(run('super_admin')).toBe(false);
    expect(run('customer')).toBe(false);
  });

  it('PUT status and every shipment workflow route use the same shared roles + permission', () => {
    const orders = read('order.routes.ts');
    const ship = read('shipping-carrier.routes.ts');
    expect(routeBlock(orders, 'put', '/:id/status')).toContain(
      'authorize(...ORDER_WORKFLOW_ROLES)'
    );
    expect(routeBlock(orders, 'put', '/:id/status')).toContain(
      "requirePermission('orders:manage')"
    );
    expect(ship).toMatch(
      /const orderWorkflowMiddleware = \[[^\]]*authorize\(\.\.\.ORDER_WORKFLOW_ROLES\)[^\]]*requirePermission\('orders:manage'\)/s
    );
    for (const p of [
      '/:storeId/orders/:orderId/ship',
      '/:storeId/orders/:orderId/ship/cancel',
      '/:storeId/shipments/:id/pickup',
      '/:storeId/shipments/:id/pickup/:pickupId/cancel',
      '/:storeId/shipments/:id/status',
    ]) {
      expect(routeBlock(ship, 'post', p), p).toContain('...orderWorkflowMiddleware');
    }
    // the order page's card and its place list: a role that may book must be able to load the card that offers the button
    for (const p of [
      '/:storeId/orders/:orderId/shipment',
      '/:storeId/orders/:orderId/shipment/places',
    ]) {
      expect(routeBlock(ship, 'get', p), p).toContain('...orderWorkflowMiddleware');
    }
  });

  it('no hand-typed role list is left on the order status route', () => {
    expect(routeBlock(read('order.routes.ts'), 'put', '/:id/status')).not.toMatch(/authorize\('/);
  });
});
