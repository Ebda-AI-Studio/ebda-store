/**
 * Who an order's customer mail goes to. A registered shopper's address lives on the customer row; a GUEST order has no
 * customer row (`customerId` null), so the address typed at checkout, snapshotted in `shippingAddress.email`, is the only copy.
 * One reader for every order fan-out (status changes, created, refunded) so a guest is never silently dropped.
 */
interface OrderContact {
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

/**
 * An account's stored language, as far as it can be trusted. Every account made before the page language was sent holds 'en'
 * that nobody chose, so only 'ar' counts; anything else is undefined and the mail, SMS or push takes the shop's default (what
 * it did before). The ONE place (private) that reads a stored account language for an order notice.
 */
function chosenAccountLanguage(
  customer: { language?: string | null } | null | undefined
): 'ar' | undefined {
  return customer?.language === 'ar' ? 'ar' : undefined;
}

/**
 * The language of a mail, SMS or push about an order: the one the order was placed in (it wins, 'en' included), else the
 * account's language when it is Arabic (an order the merchant typed in has none), else undefined: the shop's default.
 */
export function orderMailLanguage(
  order: { locale?: string | null } | null | undefined,
  customer?: { language?: string | null } | null
): 'en' | 'ar' | undefined {
  const placedIn = order?.locale;
  if (placedIn === 'ar' || placedIn === 'en') return placedIn;
  return chosenAccountLanguage(customer);
}
