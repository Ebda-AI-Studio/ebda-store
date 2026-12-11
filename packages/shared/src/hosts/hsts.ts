import { ownZones } from '../brand';

/**
 * Ruling HSTS-HOST-CLASS-1: the HSTS value depends on WHO OWNS the host.
 *
 * The storefront Worker (apps/web) serves three host classes: our own store hosts (`<slug>.ebda.app`,
 * `<slug>.myebda.com`), platform hosts, and MERCHANT-OWNED custom domains (Cloudflare for SaaS, catch-all zone route).
 * `includeSubDomains` + `preload` on a merchant's own domain would force HTTPS on every subdomain the merchant owns
 * (mail, an old shop) and ask browsers to hard-code their whole domain: not ours to ask for, and months to undo.
 * So only OUR zones get the strong value; every other host gets `max-age` alone.
 */

/**
 * Every DNS zone Ebda owns, derived from the brand config (`ownZones()`: platform zone, store zone, company host; Rulings
 * DOMAINS-1130-B, HSTS-HOST-CLASS-1). A host is "ours" when it IS one of these or sits under one. No literal list here.
 */
const OWN_ZONES: readonly string[] = ownZones();

const HSTS_OWN_ZONE = 'max-age=31536000; includeSubDomains; preload';
/** Merchant-owned custom domains and anything unknown: no includeSubDomains, no preload. */
const HSTS_CUSTOM_DOMAIN = 'max-age=31536000';

/** Lower-case, strip one port and one trailing dot. Never throws; garbage in, garbage out (and never "ours"). */
function bareHost(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toLowerCase()
    .replace(/:\d{1,5}$/, '')
    .replace(/\.$/, '');
}

/** True for one of OUR zones or any host under one. `ebda.app.evil.com` and `xebda.app` are NOT ours. */
function isOwnZoneHost(host: string | null | undefined): boolean {
  const h = bareHost(host);
  if (!h) return false;
  return OWN_ZONES.some(zone => h === zone || h.endsWith(`.${zone}`));
}

/** The `Strict-Transport-Security` value for a request host. Empty/unknown host: the safe (max-age only) value. */
export function hstsValueForHost(host: string | null | undefined): string {
  return isOwnZoneHost(host) ? HSTS_OWN_ZONE : HSTS_CUSTOM_DOMAIN;
}
