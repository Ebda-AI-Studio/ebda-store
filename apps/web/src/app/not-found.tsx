import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { UnknownHostNotFound } from '../components/UnknownHostNotFound';
import { StoreNotFound } from '../components/StoreNotFound';
import { getStore } from '../lib/store-resolver';
import { resolveStorefrontLocale } from '../lib/seo/resolve-locale';
import WholesaleProductFallback from './products/[slug]/WholesaleProductFallback';
import { notFoundKind, signupSlugForHost, unknownHostLinks } from '../lib/unknown-store-page';

/**
 * 404 served by Next when a server-component calls `notFound()` or an unknown
 * route is hit.
 *
 * HARD multi-tenant rule: a store (its `<slug>.ebda.app` host or a custom
 * domain) must NEVER show the Ebda platform landing or redirect to
 * `ebda.app` — it shows its OWN branded "page not available" so a
 * merchant's customer is never dumped onto the platform pitch / competitor
 * links. Only a host that resolves to NO store (a platform host, or an unknown
 * or inactive `<slug>.ebda.app` / custom domain) gets the generic Ebda 404
 * (Ruling SUBDOMAIN-404-1), which links out to ebda.app.
 */
/**
 * The tab and the search result of a missing page say so (3338): «Page not found · <shop>» in the page language.
 * `absolute` skips the layout's `%s | <shop>` template. Other hosts keep the layout/Ebda title.
 */
export async function generateMetadata(): Promise<Metadata> {
  const store = await getStore();
  if (notFoundKind((await headers()).get('x-store-domain'), store) !== 'store') return {};
  const locale = await resolveStorefrontLocale(
    (store.settings as Record<string, unknown> | undefined)?.defaultLanguage as string | undefined
  );
  return {
    title: {
      absolute:
        locale === 'ar'
          ? `الصفحة مش موجودة · ${store.nameAr?.trim() || store.name}`
          : `Page not found · ${store.name}`,
    },
  };
}

export default async function NotFound() {
  const h = await headers();
  const storeDomain = h.get('x-store-domain');
  const store = await getStore();

  if (notFoundKind(storeDomain, store) === 'store') {
    // The wholesale buyer's product page lives behind a product 404 (see WholesaleProductFallback); it only acts on a
    // `/products/<slug>` URL of a signed-in shopper, so every other 404 renders StoreNotFound unchanged.
    return (
      <WholesaleProductFallback>
        <StoreNotFound store={store} />
      </WholesaleProductFallback>
    );
  }

  // `<slug>.ebda.app` with no live store: offer that name (never any other store's).
  return (
    <UnknownHostNotFound links={unknownHostLinks()} startSlug={signupSlugForHost(storeDomain)} />
  );
}
