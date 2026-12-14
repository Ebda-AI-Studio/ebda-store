import { BRAND, brandUrl, canonicalStoreSuffix } from '../brand';
import { isReservedSlug } from './reserved-slugs';

type EnvLike = Record<string, string | undefined>;

/**
 * The ONE decision of a store's free public host (Rulings DOMAINS-1130-B, MYEBDA-LAYOUT-1): the store zone while
 * `EBDA_STORE_ZONE_ENABLED` is on AND the slug is allowed on the zone, otherwise the legacy host. A store whose slug is reserved on the
 * zone (it was created before the word was reserved) is never given a zone host: the zone refuses it (404), so every generated link,
 * canonical, sitemap entry, cache key and purge for it stays on `<slug>.ebda.app`, which keeps serving. A custom domain is
 * decided by the caller (`storefrontOrigin`: an active custom domain wins over this).
 */
export function storeHost(slug: string, env?: EnvLike): string {
  const s = slug.trim().toLowerCase();
  const suffix = isReservedSlug(s) ? BRAND.domains.storeSuffix : canonicalStoreSuffix(env);
  return `${s}${suffix}`;
}

/** Free storefront origin for a slug: `https://<slug>.myebda.com` (flag on, slug allowed on the zone) or `https://<slug>.ebda.app`. */
export function storeOrigin(slug: string, env?: EnvLike): string {
  return brandUrl(storeHost(slug, env));
}
