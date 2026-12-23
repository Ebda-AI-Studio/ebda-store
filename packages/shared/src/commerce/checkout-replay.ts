import { toAsciiDigits } from '../ascii-digits';
import { normalizePhoneForStorage } from '../region';

/**
 * One checkout key, one order (Ruling P07-1 b). A checkout sent again under the same key gets the first order back only when it asks
 * for the same thing; otherwise the shopper would read "success" for an address or a payment method they had already changed.
 *
 * Used by BOTH places that read an order back by its key: the order service (the first order emptied the cart) and the store engine
 * (the cart still has lines). Pure: it returns a verdict and never the details it compared.
 */

/** Every way a value can say "nothing": left out, empty, zero, not ticked. */
function text(v: unknown): string {
  if (v === undefined || v === null || v === false || v === 0) return '';
  return toAsciiDigits(String(v)).normalize('NFC').replace(/\s+/g, ' ').trim();
}

const ADDRESS_FIELDS = [
  'firstName',
  'lastName',
  'company',
  'address1',
  'address2',
  'city',
  'state',
  'governorate',
  'area',
  'street',
  'building',
  'floor',
  'apartment',
  'postalCode',
  'country',
] as const;

function addressParts(address: unknown): string[] {
  const a = (address && typeof address === 'object' ? address : {}) as Record<string, unknown>;
  return [
    ...ADDRESS_FIELDS.map(f =>
      // the checkout writes `address1` from the street fields in the language of the page: the fields themselves are compared
      f === 'address1' && text(a.street) ? '' : text(a[f])
    ),
    text(normalizePhoneForStorage(text(a.phone))),
    text(a.email).toLowerCase(),
  ];
}

/** What the shopper asked for. Ruling P07-1 names the parts: address, payment method, coupon, points, wallet, notes, delivery slot. */
interface CheckoutIntent {
  shippingAddress: unknown;
  billingAddress?: unknown;
  paymentMethod: string;
  couponCode?: string;
  pointsToRedeem?: number;
  useWallet?: boolean;
  notes?: string;
  deliveryDate?: string;
  deliveryWindowId?: string;
}

/**
 * The request as one normalised text. It holds an address, so it is only ever the INPUT of a keyed fingerprint: never stored, never
 * logged. Spaces, Arabic digits and the spelling of a phone make no difference. Left out on purpose: the total on screen (a guard,
 * not a wish: it moves by itself once the cart is empty), the page language and the SMS consent.
 */
export function checkoutIntentText(i: CheckoutIntent): string {
  return JSON.stringify([
    addressParts(i.shippingAddress),
    i.billingAddress ? addressParts(i.billingAddress) : [],
    text(i.paymentMethod).toLowerCase(),
    text(i.couponCode).toUpperCase(),
    text(i.pointsToRedeem),
    text(i.useWallet),
    text(i.notes),
    text(i.deliveryDate),
    text(i.deliveryWindowId),
  ]);
}

interface PriorCheckout {
  customerId?: string | null;
  requestHash?: string | null;
  shippingAddress?: unknown;
  /** the order was admitted as cash on delivery or InstaPay */
  manualHold?: boolean;
  /** paid at once from the wallet: such an order never records a payment method */
  paid?: boolean;
}
interface RepeatedCheckout {
  customerId?: string | null;
  /** the keyed fingerprint; a caller without one (WhatsApp) is compared by customer only, as before */
  requestHash?: string | null;
  shippingAddress?: unknown;
  paymentMethod?: string;
}

type CheckoutReplayVerdict = 'same' | 'changed' | 'other-customer';

export function checkoutReplayVerdict(
  prior: PriorCheckout,
  now: RepeatedCheckout
): CheckoutReplayVerdict {
  if ((prior.customerId ?? null) !== (now.customerId ?? null)) return 'other-customer';
  if (!now.requestHash) return 'same';
  if (prior.requestHash) return prior.requestHash === now.requestHash ? 'same' : 'changed';
  // An order from before the fingerprint: compare what the order itself kept.
  if (
    JSON.stringify(addressParts(prior.shippingAddress)) !==
    JSON.stringify(addressParts(now.shippingAddress))
  )
    return 'changed';
  const manual = now.paymentMethod === 'cod' || now.paymentMethod === 'instapay';
  return !prior.paid && !!prior.manualHold !== manual ? 'changed' : 'same';
}

/** What a refusal may say: the order number to its own customer, nothing at all to anybody else. */
export function checkoutConflictDetails(
  verdict: Exclude<CheckoutReplayVerdict, 'same'>,
  orderNumber: string
): { reason: 'changed'; orderNumber: string } | { reason: 'other-customer' } {
  return verdict === 'changed' ? { reason: 'changed', orderNumber } : { reason: 'other-customer' };
}
