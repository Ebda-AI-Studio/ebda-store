/**
 * Which language a bilingual product field shows FIRST (B7.1): the store's default language, else the language the
 * admin is using. One rule for the quick-create page and the edit page, so an Arabic store always meets the Arabic
 * name on top. Anything that is not exactly `ar` or `en` (a missing store, an unset or odd setting) falls through.
 */
export type ContentLang = 'ar' | 'en';

export function primaryContentLang(
  store: { settings?: { defaultLanguage?: string | null } | null } | null | undefined,
  uiLocale: string
): ContentLang {
  const lang = store?.settings?.defaultLanguage;
  if (lang === 'ar' || lang === 'en') return lang;
  return uiLocale === 'ar' ? 'ar' : 'en';
}
