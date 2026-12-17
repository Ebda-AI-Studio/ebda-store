/**
 * Reasons that were stored in English (a charge's failure reason, a rejected receipt's note) and are shown on billing.
 * The merchant's language wins when the text is one we know; any other text (what an owner typed) is shown as it is.
 * Applied when shown, so rows already stored are covered too.
 */
const KNOWN_AR: Record<string, string> = {
  'early downgrade payment': 'دفعة تخفيض الباقة قبل موعدها',
  'rejected by owner': 'رفضها صاحب المتجر',
};

export function localizedReason<T extends string | null | undefined>(
  raw: T,
  locale: 'ar' | 'en'
): T | string {
  if (!raw || locale !== 'ar') return raw;
  return (
    KNOWN_AR[
      raw
        .trim()
        .replace(/[.\s]+$/, '')
        .toLowerCase()
    ] ?? raw
  );
}
