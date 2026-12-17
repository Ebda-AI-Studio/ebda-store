import { BRAND } from '@ebda/shared';

/**
 * Notes stored in English on a rejected subscription receipt, shown on billing in the merchant's language. The note is typed by a
 * super-admin when rejecting (`POST /billing/claims/:id/reject`, super_admin only), stored as the claim's `reviewNote`, and shown
 * in two places: the rejected-receipt notice ("Reason: ...") and the claims list. It never reaches a charge's failure reason.
 * Mapped when shown, so rows already stored are covered. Any other text is shown as it is.
 *
 *  - "rejected by owner": the PLATFORM rejected it, not the merchant ("owner" in that note is the platform owner), so it is
 *    shown as our team's decision. English too: the raw wording reads as if the merchant did it.
 *  - "early downgrade payment": the receipt was for a downgrade that is not due yet (the payment came before its window, see
 *    PAYMENT_NOT_DUE in instapay-receipt.service.ts); said by the team that reviewed it, so it is shown as that.
 *
 * The sentence refers to the receipt (الإيصال, masculine), so the Arabic says «رفضه».
 */
const TEAM_EN = `The ${BRAND.product.nameEn} team rejected it after review`;
const TEAM_AR = `فريق ${BRAND.product.nameEn} رفضه بعد المراجعة`;

const normalize = (raw: string) =>
  raw
    .trim()
    .replace(/[.\s]+$/, '')
    .toLowerCase();

export function localizedReason<T extends string | null | undefined>(
  raw: T,
  locale: 'ar' | 'en'
): T | string {
  if (!raw) return raw;
  const key = normalize(raw);
  if (key === 'rejected by owner') return locale === 'ar' ? TEAM_AR : TEAM_EN;
  if (locale === 'ar' && key === 'early downgrade payment') return 'دفعة تخفيض الباقة قبل موعدها';
  return raw;
}
