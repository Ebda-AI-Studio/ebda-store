/**
 * Who an order's customer mail goes to. A registered shopper's address lives on the customer row; a GUEST order has no
 * customer row (`customerId` null), so the address typed at checkout, snapshotted in `shippingAddress.email`, is the only copy.
 * One reader for every order fan-out (status changes, created, refunded) so a guest is never silently dropped.
 */
export interface OrderContact {
  email: string;
  name: string;
}

export function orderContact(order: {
  customer?: { email?: string | null; firstName?: string | null; lastName?: string | null } | null;
  shippingAddress?: unknown;
}): OrderContact {
  const addr = (order.shippingAddress ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const email = order.customer?.email || str(addr.email);
  const name =
    `${order.customer?.firstName || str(addr.firstName)} ${order.customer?.lastName || str(addr.lastName)}`.trim() ||
    email ||
    'Customer';
  return { email, name };
}
