import { isLegacyStoreHost } from '../brand';
import { parseStoreHost } from './parse-store-host';
import { isReservedSlug } from './reserved-slugs';
import { storeHost } from './store-host';

/**
 * Paths that are never redirected off a legacy store host (Ruling DOMAINS-1): machine endpoints, assets and anything an
 * external system (payment gateway, webhook sender, crawler, PWA installer) holds a URL for. They keep answering on the
 * old host so no return URL, signature or cached asset path breaks during the move.
 */
const MACHINE_PATH =
  /^\/(api|_next|\.well-known|feeds|webhooks?|og|health|healthz|robots\.txt|sitemap[^/]*|llms(-full)?\.txt|favicon\.ico|manifest\.webmanifest|sw\.js)(\/|$|\.)/;

/** True for a path the legacy redirect must leave alone. Also true for any `//`-led or non-absolute path (never a redirect input). */
function isMachinePath(pathname: string): boolean {
  if (!pathname.startsWith('/') || pathname.startsWith('//')) return true;
  return MACHINE_PATH.test(pathname);
}

/**
 * The 301 target for a request on a legacy store host (`<slug>.ebda.app` once the zone flag makes `.myebda.com` canonical),
 * or `null` when no redirect applies: flag off, canonical host already, not a store subdomain, non-GET/HEAD, or a
 * machine path. The host is rebuilt from the VALIDATED slug and the canonical suffix, and the request supplies only a
 * path and query, so the target can never leave the canonical store host (not an open redirect).
 */
export function legacyStoreRedirectTarget(input: {
  host: string | null | undefined;
  pathname: string;
  search: string;
  method: string;
  enabled: boolean;
}): string | null {
  if (!input.enabled) return null;
  const method = input.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return null;
  if (!isLegacyStoreHost(input.host)) return null;
  const parsed = parseStoreHost(input.host);
  if (parsed.kind !== 'subdomain') return null;
  // A slug reserved on the new zone has no zone host (it 404s there): that store keeps serving on its legacy host, never redirected.
  if (isReservedSlug(parsed.slug)) return null;
  if (isMachinePath(input.pathname)) return null;
  const targetHost = storeHost(parsed.slug);
  try {
    const u = new URL(`https://${targetHost}/`);
    u.pathname = input.pathname;
    u.search = input.search;
    return u.host === targetHost && u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * `LEGACY_STORE_HOST_REDIRECT`: `temporary` = answer 302 (use for the first week: a 301 is cached by browsers for good and a rollback of the
 * flag cannot undo it), `true` = answer 301 (permanent, the end state). Anything else keeps the redirect off.
 */
const LEGACY_STORE_HOST_REDIRECT_ENV = 'LEGACY_STORE_HOST_REDIRECT';
export const legacyStoreRedirectStatus = (
  env: Record<string, string | undefined>
): 301 | 302 | null => {
  const v = env[LEGACY_STORE_HOST_REDIRECT_ENV];
  return v === 'true' ? 301 : v === 'temporary' ? 302 : null;
};
