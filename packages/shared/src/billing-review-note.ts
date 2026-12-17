import { BRAND } from './brand';

/**
 * The note a super-admin leaves when rejecting a subscription receipt (`POST /billing/claims/:id/reject`, super_admin only; stored as
 * the claim's `reviewNote`), as the merchant reads it. ONE place for every surface that shows it: the billing page (rejected-receipt
 * notice and claims list), the in-app bell notice and the e-mail (apps/api billing-notify.ts, email-templates/subscription-billing.ts).
 * It never reaches a charge's failure reason. Mapped when shown, so rows already stored are covered. Any other text shows as typed.
 *
 *  - "rejected by owner": the PLATFORM rejected it, not the merchant ("owner" in that note is the platform owner), so it is shown as
 *    our team's decision, in English too: the raw wording reads as if the merchant did it.
 *  - "early downgrade payment": the receipt was for a downgrade that is not due yet (PAYMENT_NOT_DUE in instapay-receipt.service.ts);
 *    said by the team that reviewed it. Arabic only: English keeps the note.
 *
 * The sentence refers to the receipt (الإيصال, masculine), so the Arabic says «رفضه».
 */
const TEAM_EN = `The ${BRAND.product.nameEn} team rejected it after review`;
const TEAM_AR = `فريق ${BRAND.product.nameEn} رفضه بعد المراجعة`;

/** The known notes are under 60 characters: a longer note is never one of them and is not looked at any further. */
const LONGEST_KNOWN_NOTE = 60;

/**
 * The note without its edge whitespace and trailing dots, lower-cased; null when it is too long to be a known note. A plain loop
 * from the end (no regular expression with an end anchor: on a long run of spaces it takes polynomial time).
 */
function normalize(raw: string): string | null {
  const text = raw.trim();
  let end = text.length;
  while (end > 0 && (text[end - 1] === '.' || text[end - 1]!.trim() === '')) end--;
  if (end > LONGEST_KNOWN_NOTE) return null;
  return text.slice(0, end).toLowerCase();
}

export function localizedReviewNote<T extends string | null | undefined>(
  raw: T,
  locale: 'ar' | 'en'
): T | string {
  if (!raw) return raw;
  const key = normalize(raw);
  if (key === null) return raw;
  if (key === 'rejected by owner') return locale === 'ar' ? TEAM_AR : TEAM_EN;
  if (locale === 'ar' && key === 'early downgrade payment') return 'دفعة تخفيض الباقة قبل موعدها';
  return raw;
}
