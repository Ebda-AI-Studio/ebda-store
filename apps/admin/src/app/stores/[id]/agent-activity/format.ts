import { formatPrice } from '@ebda/shared';

/**
 * Fields of an assistant change that hold money in integer piastres. Shown with the store currency, in the UI language, through the
 * one shared money formatter (`120000` -> `EGP 1,200` / `1,200 ج.م`), never as raw piastres.
 * `refundAmount` / `walletShare` are the refund a return approval pays back (adapters.ts admin_complete_return).
 */
export const MONEY_KEYS: ReadonlySet<string> = new Set([
  'price',
  'compareAtPrice',
  'costPrice',
  'minOrderAmount',
  'maxDiscount',
  'total',
  'refundAmount',
  'walletShare',
]);

type Fields = Record<string, { before: unknown; after: unknown }>;

/** A coupon `value` is money only for a fixed coupon; a percentage coupon's value is a percent. */
export function isMoneyField(key: string, fields: Fields = {}): boolean {
  if (MONEY_KEYS.has(key)) return true;
  if (key !== 'value') return false;
  const type = fields.type;
  return type?.after === 'fixed' || type?.before === 'fixed';
}

/** The text for a money field, or '' when the value is not a number (the caller then falls back to the plain value). */
export function moneyText(
  minor: unknown,
  currency: string | undefined,
  locale: 'ar' | 'en'
): string {
  if (typeof minor !== 'number' || !Number.isFinite(minor)) return '';
  return formatPrice(minor, { currency: currency || undefined, locale, numerals: 'latn' });
}
