/**
 * Payment METHOD marks: the ONE place that says how a way to pay is drawn on the storefront.
 *
 * A shopper recognises methods (Meeza, Fawry, InstaPay, valU, wallets), never gateways, so this
 * registry is keyed by METHOD code and never lists Paymob, Kashier or Geidea. It extends
 * `logos.ts`: `logo` names a provider-logo entry whose official file is already vendored in the repo
 * (the storefront serves a byte-identical copy from its own host under `/payment-marks/`).
 * `logo: null` = no official file in the repo yet -> the UI keeps a lettered tile. We never draw or
 * imitate a brand mark (Visa, Mastercard, Meeza, valU, Apple Pay and the wallets are missing on
 * purpose: see apps/web/public/payment-marks/SOURCES.md for the brand page of each).
 *
 * Which methods a store shows still comes from its live `/payments/config`, never from here.
 * Ruling STOREFRONT-PAYMENT-LOGOS-1.
 */
import { getProviderLogo } from './logos';

export type PaymentMethodCode =
  | 'card'
  | 'meeza'
  | 'wallet'
  | 'valu'
  | 'payatfawry'
  | 'instapay'
  | 'cod';

export interface PaymentMethodMark {
  name: string;
  nameAr: string;
  /** Short word for the lettered tile when there is no official logo. */
  tile: string;
  tileAr: string;
  /** `logos.ts` key whose vendored official file is this method's mark, or null. */
  logo: string | null;
}

export const PAYMENT_METHOD_MARKS: Record<PaymentMethodCode, PaymentMethodMark> = {
  card: { name: 'Card', nameAr: 'بطاقة', tile: 'Card', tileAr: 'بطاقة', logo: null },
  meeza: { name: 'Meeza', nameAr: 'ميزة', tile: 'Meeza', tileAr: 'ميزة', logo: null },
  wallet: {
    name: 'Mobile wallet',
    nameAr: 'محفظة إلكترونية',
    tile: 'Wallet',
    tileAr: 'محفظة',
    logo: null,
  },
  valu: {
    name: 'valU installments',
    nameAr: 'تقسيط فاليو',
    tile: 'valU',
    tileAr: 'valU',
    logo: null,
  },
  payatfawry: {
    name: 'Pay at Fawry',
    nameAr: 'ادفع في فوري',
    tile: 'Fawry',
    tileAr: 'فوري',
    logo: 'fawry',
  },
  instapay: {
    name: 'InstaPay',
    nameAr: 'إنستاباي',
    tile: 'InstaPay',
    tileAr: 'إنستاباي',
    logo: 'instapay',
  },
  cod: {
    name: 'Cash on Delivery',
    nameAr: 'الدفع عند الاستلام',
    tile: 'COD',
    tileAr: 'عند الاستلام',
    logo: null,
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
  if (Object.prototype.hasOwnProperty.call(PAYMENT_METHOD_MARKS, method)) {
    return method as PaymentMethodCode;
  }
  if (method === 'fawry') return 'payatfawry';
  if (method === 'cash_on_delivery') return 'cod';
  if (GATEWAY_IDS.has(method)) return 'card';
  return null;
}

/** Path of the official file served from the store's own host, or null for the lettered tile. */
export function paymentMarkAsset(code: PaymentMethodCode): string | null {
  const logo = PAYMENT_METHOD_MARKS[code].logo;
  if (!logo) return null;
  const asset = getProviderLogo(logo).asset;
  return asset ? asset.replace('/provider-logos/', '/payment-marks/') : null;
}
