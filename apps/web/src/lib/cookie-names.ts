/**
 * The storefront's own cookie names, in ONE place (edge-safe: no imports).
 *
 * The cookies used to carry the platform's old working name (`force-*`). They are `ebda-*` now. For a while the old
 * names are still READ (a visitor keeps the language and the cookie choice they already made) and only the new names
 * are WRITTEN. Drop the `LEGACY_*` names and `readEitherCookie` once the old cookies have expired everywhere
 * (their longest life is one year, so after 2027-12).
 */
export const LANG_COOKIE = 'ebda-language';
export const LEGACY_LANG_COOKIE = 'force-language';
export const CONSENT_COOKIE = 'ebda-cookie-consent';
export const LEGACY_CONSENT_COOKIE = 'force-cookie-consent';
export const DRAFT_COOKIE = 'ebda-preview-draft';
export const LEGACY_DRAFT_COOKIE = 'force-preview-draft';

/** The value of the new cookie, else of the old one. `get` is a `request.cookies.get` or `cookies().get`. */
export function readEitherCookie(
  get: (name: string) => { value: string } | undefined,
  name: string,
  legacyName: string
): string | undefined {
  return get(name)?.value ?? get(legacyName)?.value;
}

/** `ar` or `en` out of a raw cookie value, else undefined. */
export function asLang(value: string | undefined): 'ar' | 'en' | undefined {
  return value === 'ar' || value === 'en' ? value : undefined;
}

const LANG_ONLY_PAIR = /^(ebda-language|force-language)=(ar|en)$/;

/**
 * The language of a Cookie header that carries NOTHING but the language cookie(s): `''` for no header,
 * `'ar'|'en'` for the language, `null` for any other cookie, an unknown value, or a clash. Both names may be present
 * (a visitor from before the rename); the new name wins, the way the app reads it. Used by the edge page caches,
 * where any other cookie bypasses the cache and the language is part of the key.
 */
export function langOnlyCookieHeader(header: string | null): '' | 'ar' | 'en' | null {
  if (header === null) return '';
  const seen: Record<string, 'ar' | 'en'> = {};
  const parts = header.trim().split(/;\s*/);
  if (parts.length > 2) return null;
  for (const part of parts) {
    const m = LANG_ONLY_PAIR.exec(part);
    if (!m || seen[m[1]]) return null;
    seen[m[1]] = m[2] as 'ar' | 'en';
  }
  return seen[LANG_COOKIE] ?? seen[LEGACY_LANG_COOKIE] ?? null;
}

/** The language cookie in a raw Cookie header (new name first, then the old one), anywhere in the header. */
export function langFromCookieHeader(header: string | null): 'ar' | 'en' | undefined {
  const h = header ?? '';
  const pick = (name: string) => new RegExp(`(?:^|;\\s*)${name}=(ar|en)(?:;|$)`).exec(h)?.[1];
  return asLang(pick(LANG_COOKIE) ?? pick(LEGACY_LANG_COOKIE));
}

/** True only when the NEW language cookie is present with this value (the old one never counts: it must be migrated). */
export function hasNewLangCookie(header: string | null, locale: 'ar' | 'en'): boolean {
  return new RegExp(`(?:^|;\\s*)${LANG_COOKIE}=${locale}(?:;|$)`).test(header ?? '');
}
