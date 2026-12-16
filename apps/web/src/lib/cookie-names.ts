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

/** The analytics cookie PostHog leaves (`ph_<project key>_posthog`); the server never reads it, so it never changes a page. */
const ANALYTICS_COOKIE = /^ph_[A-Za-z0-9_-]{4,64}_posthog$/;
/** Longest Cookie header the edge page cache will look at; more than this is a real session, not a banner click. */
const EDGE_COOKIE_MAX = 1200;

/** What a cached page is rendered for: `n` = no valid consent cookie (banner), `0` = marketing refused, `1` = marketing accepted. */
export type EdgeConsent = 'n' | '0' | '1';

/** The consent cookie as the server (layout.tsx) reads it: valid only as `{marketing: boolean, v: 1, ...}`. */
function consentOfValue(raw: string): EdgeConsent | null {
  if (raw.length > 200) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(raw)) as { marketing?: unknown; v?: unknown };
    if (parsed && typeof parsed.marketing === 'boolean' && parsed.v === 1)
      return parsed.marketing ? '1' : '0';
  } catch {
    // malformed: not a cookie the page was rendered for
  }
  return null;
}

/**
 * What the edge page cache may key a visitor by (COST-LIMITS-1216): the language cookie, the consent cookie (its VALUE decides
 * whether pixel scripts are rendered into the page, so it is part of the key) and PostHog's analytics cookie (ignored: the
 * server never reads it). `null` = any other cookie, a malformed or duplicated one, or a header too long: bypass.
 */
export function edgeCookieClass(
  header: string | null
): { lang: '' | 'ar' | 'en'; consent: EdgeConsent } | null {
  if (header === null) return { lang: '', consent: 'n' };
  if (header.length > EDGE_COOKIE_MAX) return null;
  const seen = new Map<string, string>();
  for (const part of header.trim().split(/;\s*/)) {
    const eq = part.indexOf('=');
    if (eq <= 0) return null;
    const name = part.slice(0, eq);
    const value = part.slice(eq + 1);
    if (ANALYTICS_COOKIE.test(name)) continue;
    if (
      name !== LANG_COOKIE &&
      name !== LEGACY_LANG_COOKIE &&
      name !== CONSENT_COOKIE &&
      name !== LEGACY_CONSENT_COOKIE
    )
      return null;
    if (seen.has(name)) return null;
    seen.set(name, value);
  }
  const langOf = (name: string): 'ar' | 'en' | null | undefined => {
    const v = seen.get(name);
    return v === undefined ? undefined : v === 'ar' || v === 'en' ? v : null;
  };
  const newLang = langOf(LANG_COOKIE);
  const oldLang = langOf(LEGACY_LANG_COOKIE);
  if (newLang === null || oldLang === null) return null;
  // The new consent cookie wins over the old one, the way the page reads it.
  const rawConsent = seen.get(CONSENT_COOKIE) ?? seen.get(LEGACY_CONSENT_COOKIE);
  const consent = rawConsent === undefined ? 'n' : consentOfValue(rawConsent);
  if (consent === null) return null;
  return { lang: newLang ?? oldLang ?? '', consent };
}

/** The cookie header a cached page is RENDERED with: the language and a canonical consent, nothing else of the visitor's. */
export function canonicalEdgeCookie(c: {
  lang: '' | 'ar' | 'en';
  consent: EdgeConsent;
}): string | null {
  const parts: string[] = [];
  if (c.lang) parts.push(`${LANG_COOKIE}=${c.lang}`);
  if (c.consent !== 'n')
    parts.push(
      `${CONSENT_COOKIE}=${encodeURIComponent(
        JSON.stringify({ marketing: c.consent === '1', v: 1, ts: '1970-01-01T00:00:00.000Z' })
      )}`
    );
  return parts.length > 0 ? parts.join('; ') : null;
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
