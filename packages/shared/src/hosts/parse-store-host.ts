import { BRAND, isUntrustedStoreHost, matchStoreSuffix } from '../brand';
import { isLegacyReservedSlug, isReservedSlug } from './reserved-slugs';
import { validateStoreSlugFormat } from './slug';

/** Platform surfaces (never a store) that live on, or in front of, a host. */
export type PlatformApp =
  | 'marketing'
  | 'storeApp'
  | 'api'
  | 'orders'
  | 'docs'
  | 'help'
  | 'status'
  | 'whatsapp'
  | 'preview'
  /** The bare store zone (`myebda.com`): not a store, redirected to `BRAND.hosts.storeZoneApexRedirect`. */
  | 'storeZoneApex';

/**
 * What a request `Host` is for.
 *
 *  - `subdomain` — a store's free address, `<slug>` under ANY accepted store suffix (`BRAND.hosts.acceptedStoreSuffixes`:
 *                  `.ebda.app` always, `.myebda.com` while EBDA_STORE_ZONE_ENABLED; exactly ONE label before the suffix; the slug is
 *                  the identity, the suffix never is).
 *  - `custom`    — anything else that is a well-formed public hostname: a merchant
 *                  custom domain candidate. The resolver still has to find it in the
 *                  database; a miss is a 404.
 *  - `platform`  — one of OUR hosts (apex, app., api., …) or a hosting-provider
 *                  preview host. These never render a store.
 *  - `invalid`   — empty, malformed, an IP, `localhost`, a reserved label that has no
 *                  platform surface, or a multi-label name under a store suffix. 404.
 */
export type ParsedStoreHost =
  | { kind: 'subdomain'; slug: string }
  | { kind: 'custom'; hostname: string }
  | { kind: 'platform'; app: PlatformApp }
  | { kind: 'invalid' };

export interface ParseStoreHostOptions {
  /**
   * Accept `<slug>.ebda.localhost` and `<slug>.localhost` as store subdomains.
   * LOCAL DEV ONLY: callers pass `process.env.NODE_ENV !== 'production'`. Off by
   * default so a production Host header can never reach a store this way.
   */
  allowDevSuffixes?: boolean;
}

/** Dev-only store suffixes (longest first so `.ebda.localhost` wins). */
export const DEV_STORE_SUFFIXES = ['.ebda.localhost', '.localhost'] as const;

/** Hosting-provider preview suffixes: any subdomain is a platform preview host. */
export const PREVIEW_HOST_SUFFIXES = [
  'workers.dev',
  'netlify.app',
  'ngrok.io',
  'ngrok-free.app',
] as const;

/** Reserved labels that front a real platform surface under `.ebda.app`. */
const PLATFORM_LABELS: Readonly<Record<string, PlatformApp>> = {
  store: 'storeApp',
  api: 'api',
  orders: 'orders',
  docs: 'docs',
  help: 'help',
  status: 'status',
  whatsapp: 'whatsapp',
};

const DNS_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * Lowercase, drop the port and a single trailing dot. Returns `null` for
 * anything that cannot be a DNS hostname (empty, whitespace, brackets/IPv6,
 * userinfo, paths, non-ASCII). Punycode (`xn--…`) is plain ASCII and passes.
 */
export function normalizeHost(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  let host = raw.trim().toLowerCase();
  if (!host) return null;
  host = host.replace(/:\d{1,5}$/, '');
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (!host || host.length > 253) return null;
  // A remaining ':' means IPv6 / junk; brackets, '/', '@', spaces, non-ASCII etc.
  // are all outside this alphabet.
  if (!/^[a-z0-9.-]+$/.test(host)) return null;
  return host;
}

function isWellFormedHostname(host: string): boolean {
  const labels = host.split('.');
  if (labels.length < 2) return false;
  if (!labels.every(l => DNS_LABEL.test(l))) return false;
  // An all-numeric TLD is an IP-ish name, never a registrable domain.
  return !/^\d+$/.test(labels[labels.length - 1]);
}

function storeLabel(host: string, suffix: string): string | null {
  return host.endsWith(suffix) ? host.slice(0, -suffix.length) : null;
}

/**
 * `zone` = the label sits under the STORE ZONE (`<label>.myebda.com`): every reserved word (the FULL list) is refused with
 * no platform surface, because `store.myebda.com` is not the store app (that lives on ebda.app) and `admin.myebda.com` must
 * 404, never fall through to a store or the platform. Under the legacy suffix the pre-myebda list applies, unchanged.
 */
function classifyLabel(label: string, zone = false): ParsedStoreHost {
  if (label.includes('.')) return { kind: 'invalid' }; // x.y.<suffix>: only ONE label before the suffix is a store
  if (zone) {
    if (isReservedSlug(label)) return { kind: 'invalid' };
  } else if (isLegacyReservedSlug(label)) {
    const app = PLATFORM_LABELS[label];
    return app ? { kind: 'platform', app } : { kind: 'invalid' };
  }
  const format = validateStoreSlugFormat(label);
  return format.ok ? { kind: 'subdomain', slug: format.slug } : { kind: 'invalid' };
}

/**
 * Classify a request host. Pure and total: it never throws and never defaults
 * to a store — anything it cannot positively identify is `invalid` (404).
 */
export function parseStoreHost(
  rawHost: string | null | undefined,
  options: ParseStoreHostOptions = {}
): ParsedStoreHost {
  const host = normalizeHost(rawHost);
  if (!host) return { kind: 'invalid' };

  // Literal IPs and localhost are never stores (except the explicit dev suffixes).
  if (IPV4.test(host)) return { kind: 'invalid' };

  const apex = BRAND.domains.marketing;
  if (host === apex) return { kind: 'platform', app: 'marketing' };

  // Under an accepted store suffix that is not trusted yet (the store zone flag is off), or the bare store base
  // domain: never a store and never a custom domain. Fail closed, no database lookup (Ruling DOMAINS-1).
  if (isUntrustedStoreHost(host)) return { kind: 'invalid' };
  // The bare store zone (trusted: flag on) is ours but is never a store: the web Worker redirects it to
  // BRAND.hosts.storeZoneApexRedirect. (The legacy base domain is the platform apex, handled above.)
  if (host === BRAND.hosts.storeZone) return { kind: 'platform', app: 'storeZoneApex' };

  const matchedSuffix = matchStoreSuffix(host);
  const brandLabel = matchedSuffix === null ? null : storeLabel(host, matchedSuffix);
  if (brandLabel !== null) {
    const inZone = matchedSuffix === `.${BRAND.hosts.storeZone}`;
    // `www.ebda.app` is the marketing site's alias, not a reserved-and-dead label. `www.myebda.com` is reserved: no surface.
    if (brandLabel === 'www' && !inZone) return { kind: 'platform', app: 'marketing' };
    return classifyLabel(brandLabel, inZone);
  }

  if (host === 'localhost' || host.endsWith('.localhost')) {
    if (!options.allowDevSuffixes) return { kind: 'invalid' };
    for (const suffix of DEV_STORE_SUFFIXES) {
      const label = storeLabel(host, suffix);
      if (label !== null) {
        const parsed = classifyLabel(label);
        // Reserved platform labels have no dev surface; treat as invalid, not platform.
        return parsed.kind === 'subdomain' ? parsed : { kind: 'invalid' };
      }
    }
    return { kind: 'invalid' };
  }

  if (PREVIEW_HOST_SUFFIXES.some(suffix => host.endsWith(`.${suffix}`))) {
    return { kind: 'platform', app: 'preview' };
  }

  if (!isWellFormedHostname(host)) return { kind: 'invalid' };
  return { kind: 'custom', hostname: host };
}
