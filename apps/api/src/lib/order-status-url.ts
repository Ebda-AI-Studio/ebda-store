import { storefrontOrigin } from '@ebda/shared';
import { signOrderStatusLinkToken } from './order-status-link-token';

/** An order that ended (cancelled, refunded) has nothing for the shopper to follow, so no link is made for it. */
const NO_LINK_STATUSES = new Set(['cancelled', 'refunded']);

/**
 * The shopper's private, view-only status link (`<storefront>/o/<token>`) that the merchant puts in the WhatsApp message
 * they send by hand (register row 3252). Same signed token the COD confirmation message carries: bound to this store and
 * order, 14 days, no personal data inside, opens the minimal summary only. Undefined when the order ended or the signing
 * secret is not set (the message then goes without a link, never with a broken one).
 */
export function orderStatusUrl(
  store: { slug: string; domain?: string | null },
  storeId: string,
  order: { id: string; status: string },
  now: number = Date.now()
): string | undefined {
  if (NO_LINK_STATUSES.has(order.status)) return undefined;
  try {
    return `${storefrontOrigin(store)}/o/${signOrderStatusLinkToken(storeId, order.id, now)}`;
  } catch {
    return undefined;
  }
}
