import type { BillingCard, BillingInfo } from './types';
import { storeTimeZone } from '../../lib/store-time';
import { withNumerals, type TrialEndMethod } from '@ebda/shared';

/** Which end-of-trial rule applies to the store NOW: the billing job reads the chosen method first, then a saved card. */
export function trialEndMethod(
  info: Pick<BillingInfo, 'billingMethod' | 'hasPaymentMethod'>
): TrialEndMethod {
  if (info.billingMethod === 'instapay') return 'instapay';
  return info.hasPaymentMethod ? 'card' : 'none';
}

export type UiLocale = 'ar' | 'en';

export function planLabel(
  p: { nameEn: string; nameAr: string } | undefined,
  fallback: string,
  locale: UiLocale
): string {
  if (!p) return fallback;
  return locale === 'ar' ? p.nameAr : p.nameEn;
}

export function fmtDate(iso: string | null | undefined, locale: UiLocale): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString(
    locale === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB',
    withNumerals({
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: storeTimeZone(),
    })
  );
}

/** "•••• 4242 visa" (brand omitted when unknown). */
export function cardLabel(card: BillingCard | null | undefined): string {
  if (!card?.last4) return '';
  return `•••• ${card.last4}${card.brand ? ` ${card.brand}` : ''}`;
}
