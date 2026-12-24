/**
 * The orders this browser sent to a payment gateway, each with that payment's transaction number. A gateway return names
 * only the number (which can be guessed), so the order is read from here, and only when the numbers match. Two hours.
 * Not the saved checkout form (savedCheckout.ts, written only with consent): this holds no contact or payment details.
 *
 * Key format: `force:pending-order:<storeId>`
 */

const PENDING_ORDER_TTL_MS = 2 * 60 * 60 * 1000;
const pendingOrderKey = (storeId: string) => `force:pending-order:${storeId}`;

/** Payments under way at once in one browser (two tabs, a second try): the oldest drops off. */
const PENDING_ORDERS_KEPT = 5;
type PendingOrder = { orderId: string; transaction: string; at: number };

/** The unexpired entries. Throws when storage is unreadable. */
function readPendingOrders(storeId: string): PendingOrder[] {
  const saved: unknown = JSON.parse(window.localStorage.getItem(pendingOrderKey(storeId)) ?? '[]');
  if (!Array.isArray(saved)) return [];
  return (saved as PendingOrder[]).filter(
    p => typeof p?.orderId === 'string' && Date.now() - p.at <= PENDING_ORDER_TTL_MS
  );
}

function writePendingOrders(storeId: string, orders: PendingOrder[]): void {
  if (orders.length === 0) window.localStorage.removeItem(pendingOrderKey(storeId));
  else window.localStorage.setItem(pendingOrderKey(storeId), JSON.stringify(orders));
}

export function rememberPendingOrder(storeId: string, orderId: string, transaction: string): void {
  try {
    const others = readPendingOrders(storeId).filter(p => p.transaction !== transaction);
    writePendingOrders(
      storeId,
      [...others, { orderId, transaction, at: Date.now() }].slice(-PENDING_ORDERS_KEPT)
    );
  } catch {
    // Storage disabled: the page still says the payment is not confirmed, without an order number.
  }
}

/** The remembered order, only if the payment coming back is the one it left with. */
export function recallPendingOrder(storeId: string, transaction: string): string | null {
  try {
    return readPendingOrders(storeId).find(p => p.transaction === transaction)?.orderId ?? null;
  } catch {
    return null;
  }
}

/** The gateway answered for this order: a shared device keeps nothing about it. */
export function forgetPendingOrder(storeId: string, orderId: string): void {
  try {
    writePendingOrders(
      storeId,
      readPendingOrders(storeId).filter(p => p.orderId !== orderId)
    );
  } catch {
    // Non-fatal: it expires by itself.
  }
}

/** Sign-out or account deletion: every remembered payment of this store goes. */
export function forgetPendingOrders(storeId: string): void {
  try {
    window.localStorage.removeItem(pendingOrderKey(storeId));
  } catch {
    // Non-fatal: they expire by themselves.
  }
}
