/**
 * Payment METHOD marks: the ONE place that says how a way to pay is drawn on the storefront.
 *
 * A shopper recognises methods (Meeza, Fawry, InstaPay, valU, wallets), never gateways, so this
 * registry is keyed by METHOD code and never lists Paymob, Kashier or Geidea. A method with an
 * official file names it in `file`; the storefront serves that file from its own host under
 * `/payment-marks/` (apps/web/public/payment-marks, sources in its SOURCES.md). `file: null` = no
 * official file yet -> the UI keeps a lettered tile. We never draw or imitate a brand mark.
 *
 * Adding a mark (Visa, Mastercard, valU ...) is ONE edit here: copy the official file into
 * apps/web/public/payment-marks, set `file` on the method, list its source in SOURCES.md.
 *
 * Which methods a store shows still comes from its live `/payments/config`, never from here: a
 * method that `deriveAcceptedPaymentBadges` does not produce (Apple Pay today) is never drawn.
 * Ruling STOREFRONT-PAYMENT-LOGOS-1.
 */

export type PaymentMethodCode =
  | 'card'
  | 'meeza'
  | 'wallet'
  | 'valu'
  | 'payatfawry'
  | 'instapay'
  | 'applepay'
  | 'cod';

/** An official mark file served from `/payment-marks/<name>`. */
interface PaymentMarkFile {
  name: string;
  /** Intrinsic pixel size (the viewBox size for an SVG), so the box is reserved before it loads. */
  width: number;
  height: number;
  /**
   * true = the mark sits on the shared neutral plate; false = the file carries its own outline (Apple
   * Pay) and is shown alone, unaltered, with clear space of 1/10 of its height.
   */
  plate: boolean;
  /** Displayed height in px (the file is only ever scaled, never changed). */
  displayHeight: number;
}

interface PaymentMethodMark {
  name: string;
  nameAr: string;
  /** Short word for the lettered tile when there is no official file. */
  tile: string;
  tileAr: string;
  file: PaymentMarkFile | null;
}

export const PAYMENT_METHOD_MARKS: Record<PaymentMethodCode, PaymentMethodMark> = {
  card: { name: 'Card', nameAr: 'بطاقة', tile: 'Card', tileAr: 'بطاقة', file: null },
  meeza: {
    name: 'Meeza',
    nameAr: 'ميزة',
    tile: 'Meeza',
    tileAr: 'ميزة',
    // The Meeza site's own 512 px image (a square with its own white margin), so it shows a little taller.
    file: { name: 'meeza.png', width: 512, height: 512, plate: true, displayHeight: 28 },
  },
  wallet: {
    name: 'Mobile wallet',
    nameAr: 'محفظة إلكترونية',
    tile: 'Wallet',
    tileAr: 'محفظة',
    file: null,
  },
  valu: {
    name: 'valU installments',
    nameAr: 'تقسيط فاليو',
    tile: 'valU',
    tileAr: 'valU',
    file: null,
  },
  payatfawry: {
    name: 'Pay at Fawry',
    nameAr: 'ادفع في فوري',
    tile: 'Fawry',
    tileAr: 'فوري',
    file: { name: 'fawry.webp', width: 260, height: 64, plate: true, displayHeight: 20 },
  },
  instapay: {
    name: 'InstaPay',
    nameAr: 'إنستاباي',
    tile: 'InstaPay',
    tileAr: 'إنستاباي',
    file: { name: 'instapay.webp', width: 102, height: 64, plate: true, displayHeight: 20 },
  },
  // Registered, not drawn: `/payments/config` does not say Apple Pay is enabled, so no badge carries this code.
  applepay: {
    name: 'Apple Pay',
    nameAr: 'Apple Pay',
    tile: 'Apple Pay',
    tileAr: 'Apple Pay',
    file: { name: 'applepay.svg', width: 166, height: 106, plate: false, displayHeight: 26 },
  },
  cod: {
    name: 'Cash on Delivery',
    nameAr: 'الدفع عند الاستلام',
    // The short word on the cart's "We accept" mark. The full name ("Cash on Delivery", the store's own) is read once beside it;
    // a tile that repeats the whole phrase made the cart text say it twice (QA 2026-12-14).
    tile: 'Cash',
    tileAr: 'كاش',
    file: null,
  },
};

const GATEWAY_IDS = new Set(['paymob', 'kashier', 'geidea', 'fawry']);

/**
 * Method code behind a checkout option id or a config method code. `paymob:meeza` -> `meeza`;
 * a bare gateway id (`kashier`, `geidea`, `paymob`) is a hosted CARD page -> `card`; `fawry` alone
 * is Pay at Fawry. Unknown ids -> null (never guess a mark).
 */
export function resolvePaymentMethodCode(id: string): PaymentMethodCode | null {
  const lower = id.toLowerCase();
  const method = lower.includes(':') ? lower.slice(lower.indexOf(':') + 1) : lower;
  if (method === 'apple_pay') return 'applepay';
  if (Object.prototype.hasOwnProperty.call(PAYMENT_METHOD_MARKS, method)) {
    return method as PaymentMethodCode;
  }
  if (method === 'fawry') return 'payatfawry';
  if (method === 'cash_on_delivery') return 'cod';
  if (GATEWAY_IDS.has(method)) return 'card';
  return null;
}

/** The method's official file (served from the store's own host), or null for the lettered tile. */
export function paymentMarkFile(
  code: PaymentMethodCode
): (PaymentMarkFile & { src: string }) | null {
  const file = PAYMENT_METHOD_MARKS[code].file;
  return file ? { ...file, src: `/payment-marks/${file.name}` } : null;
}
