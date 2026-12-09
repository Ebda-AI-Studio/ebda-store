import { CONSENT_COOKIE, LEGACY_CONSENT_COOKIE } from './cookie-names';

/**
 * Client-side parse of the `ebda-cookie-consent` cookie (or the old `force-cookie-consent`). Mirrors
 * `ConsentContext.tsx`'s own `readCookieClient` — kept as a standalone,
 * dependency-free function (rather than importing from the context module)
 * so it can be used by components that mount before `ConsentProvider` has
 * synced, e.g. the tenant-cacheable routing tree's
 * `ConsentGatedMarketingPixels` (see
 * docs/plans/done/2026-07-12-tenant-cacheable-routing.md §3.6).
 */
export function readMarketingConsentFromCookie(): boolean {
  if (typeof document === 'undefined') return false;
  const read = (name: string) => document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  const match = read(CONSENT_COOKIE) ?? read(LEGACY_CONSENT_COOKIE);
  if (!match) return false;
  try {
    const parsed = JSON.parse(decodeURIComponent(match[1])) as {
      marketing?: boolean;
      v?: number;
    };
    return !!parsed && parsed.v === 1 && parsed.marketing === true;
  } catch {
    return false;
  }
}
