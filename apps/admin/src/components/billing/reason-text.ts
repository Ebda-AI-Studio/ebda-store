import { BRAND } from '@ebda/shared';

/**
 * Reasons that were stored in English and are shown on billing: the note a super-admin typed when rejecting a subscription
 * receipt (`POST /billing/claims/:id/reject`, super_admin only; stored as `reviewNote`, shown as the notice's "Reason" and in a
 * charge's reason column). Mapped when shown, so rows already stored are covered. Any other text is shown as it is.
 *
 *  - "rejected by owner": the PLATFORM rejected it, not the merchant ("owner" in that note is the platform owner), so it is
 *    shown as our team's decision. English too: the raw wording reads as if the merchant did it.
 *  - "early downgrade payment": the receipt was for a downgrade that is not due yet (the payment came before its window, see
 *    PAYMENT_NOT_DUE in instapay-receipt.service.ts); said by the team that reviewed it, so it is shown as that.
 *
 * `about` is the noun the sentence refers to, so the Arabic agrees with it: a receipt (الإيصال, masculine) in the notice, a
 * payment (الدفعة, feminine) in the charge list.
 */
export type ReasonAbout = 'receipt' | 'payment';

const TEAM_EN = `The ${BRAND.product.nameEn} team rejected it after review`;
const teamAr = (about: ReasonAbout) =>
  `فريق ${BRAND.product.nameEn} ${about === 'receipt' ? 'رفضه' : 'رفضها'} بعد المراجعة`;

const normalize = (raw: string) =>
  raw
    .trim()
    .replace(/[.\s]+$/, '')
    .toLowerCase();

export function localizedReason<T extends string | null | undefined>(
  raw: T,
  locale: 'ar' | 'en',
  about: ReasonAbout
): T | string {
  if (!raw) return raw;
  const key = normalize(raw);
  if (key === 'rejected by owner') return locale === 'ar' ? teamAr(about) : TEAM_EN;
  if (locale === 'ar' && key === 'early downgrade payment') return 'دفعة تخفيض الباقة قبل موعدها';
  return raw;
}
