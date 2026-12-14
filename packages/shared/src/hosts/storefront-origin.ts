import { brandUrl } from '../brand';
import { storeOrigin } from './store-host';

/**
 * The public origin of a store's storefront: its custom domain when it has
 * one, otherwise its free `<slug>` address on the storefront base domain (`BRAND.domains.storeSuffix`). NEVER a path under the
 * apex (`<apex>/<slug>` is not a store URL). Use this — not string
 * concatenation with a web base URL — wherever an absolute storefront link is
 * built (emails, payment redirects, feeds, sitemaps).
 */
export function storefrontOrigin(store: { slug: string; domain?: string | null }): string {
  const domain = store.domain?.trim().toLowerCase();
  return domain ? brandUrl(domain) : storeOrigin(store.slug);
}
