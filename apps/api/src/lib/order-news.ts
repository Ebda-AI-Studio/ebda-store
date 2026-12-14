import { auditLogExists } from './definer';

/**
 * Why an order is no news for the shop owner, or null when it is. `order/created` fires again when a cash order is marked paid,
 * delivered or settled, so a mail that starts from it has to ask this first (new-order mail, first-order mail).
 *
 * `typed_in`: an order the shop made itself. The `order.admin_created` record is the only mark such an order has. A look-up that
 * fails THROWS: each caller decides what is worse, a mail too many or one that is missed.
 */
export async function orderNoNews(
  order: { id: string; createdAt: Date | string },
  maxAgeMs: number,
  now: Date = new Date()
): Promise<'too_old' | 'typed_in' | null> {
  if (now.getTime() - new Date(order.createdAt).getTime() > maxAgeMs) return 'too_old';
  return (await auditLogExists('order.admin_created', 'order', order.id)) ? 'typed_in' : null;
}
