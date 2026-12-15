/**
 * The roles that run a store's own order workflow: confirm / ship / cancel an order AND book, cancel or move its shipment.
 * ONE list on purpose (first live Bosta order, 2026-12-14: a super admin could book a shipment but got 403 on "Confirm order").
 * Ebda's super-admin approves subscriptions, never a store's own orders (ruling ORDER-MONEY-SUPERADMIN). Staff with
 * `orders:manage` may confirm orders and book, print, pick up and track couriers (Ahmad, ruling STAFF-BOOK-COURIER-1:
 * "4 yes they can"); super_admin stays refused.
 *
 * Used by order.routes.ts PUT /:id/status and the order-workflow routes of shipping-carrier.routes.ts, and pinned by
 * routes/__tests__/order-workflow-roles.test.ts. Its own dependency-free module so a test that mocks `rbac` keeps it.
 */
export const ORDER_WORKFLOW_ROLES = ['store_admin', 'staff'] as const;
