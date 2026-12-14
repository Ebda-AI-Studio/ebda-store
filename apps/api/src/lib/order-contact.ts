/**
 * Who an order's customer notices go to. The contact TYPED at checkout (`shippingAddress.email / firstName / lastName`,
 * snapshotted on the order) wins: a signed-in shopper who types another name or address for this order means THAT person,
 * and using the profile address instead reaches the wrong inbox. The account (customer row) is only the fallback for a
 * field the checkout left blank; a GUEST order has no customer row, so the snapshot is the only copy. One reader for every
 * order fan-out (status changes, created, refunded, payment link, invoice) and for the admin order read, so they agree.
 */
interface OrderContact {
  email: string;
  name: string;
  /** The phone typed at checkout, else the account's ('' when neither). */
  phone: string;
}

const typed = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** The account's fields with the checkout-typed contact applied over them (a blank typed field falls back to the account). */
export function checkoutContactOver<
  C extends { email?: string | null; firstName?: string | null; lastName?: string | null },
>(customer: C | null | undefined, shippingAddress: unknown): C | null {
  if (!customer) return null;
  const addr = (shippingAddress ?? {}) as Record<string, unknown>;
  const first = typed(addr.firstName);
  const last = typed(addr.lastName);
  const email = typed(addr.email).toLowerCase();
  // a typed name replaces the account name as a PAIR (a typed first name beside the profile's last name is a mixed-up person)
  const named = first || last ? { firstName: first, lastName: last } : {};
  return { ...customer, ...named, ...(email ? { email } : {}) };
}

export function orderContact(order: {
  customer?: {
    email?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    phone?: string | null;
  } | null;
  shippingAddress?: unknown;
}): OrderContact {
  const c = checkoutContactOver(order.customer ?? { email: '' }, order.shippingAddress);
  const email = c?.email || '';
  const name = `${c?.firstName || ''} ${c?.lastName || ''}`.trim() || email || 'Customer';
  const phone =
    typed((order.shippingAddress as Record<string, unknown> | null)?.phone) ||
    order.customer?.phone ||
    '';
  return { email, name, phone };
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
