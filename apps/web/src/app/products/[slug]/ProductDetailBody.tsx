import type { Metadata } from 'next';
import { permanentRedirect, notFound } from 'next/navigation';
import type { ResolvedStore } from '../../../lib/store-resolver';
import { API_URL } from '../../../lib/api';
import { StoreTemporarilyUnavailableError } from '../../../lib/store-unavailable';
import {
  fetchWithDeadline,
  isDeadlineError,
  OPTIONAL_READ_DEADLINE_MS,
} from '../../../lib/fetch-deadline';
import { publicLayoutUrl } from '../../../lib/preview-draft';
import { fetchSlugRedirect, localizedRedirectUrl } from '../../../lib/slug-redirect';
import { fetchPublicShippingZonesServer } from '../../../lib/shipping-public-server';
import { catalogueCache, withOwnerPreview } from '../../../lib/owner-preview-fetch';
import {
  resolveLayoutSettings,
  type StoreLayoutSettings,
  fromMinor,
  REGION,
  defaultPageDocument,
} from '@ebda/shared';
import { fetchPageDocument } from '../../../lib/page-document';
import { PageDocumentProvider } from '../../../builder/render/PageDocument';
import { allowedParentOrigins } from '../../../builder/preview/allowed-parent-origins';
import { pickMetaDescription } from '../../../lib/seo/meta-description';
import { buildOgImages } from '../../../lib/seo/og-images';
import type { StorefrontLocale } from '../../../lib/seo/resolve-locale';
import {
  productJsonLd,
  localizedField,
  BREADCRUMB_LABELS,
  breadcrumbJsonLd,
  faqPageJsonLd,
  storeAbsoluteUrl,
} from '../../../lib/structured-data';
import { JsonLd } from '../../../components/JsonLd';
import ProductDetailClient from './ProductDetailClient';
import { fetchCodOffer } from '../../../lib/cod-offer';
import { fetchInstalmentOffer } from '../../../lib/instalment-offer';

/**
 * Product detail (PDP) page body — extracted 2026-07-12 (tenant-cacheable
 * routing, Phase 1) so the SAME rendering logic serves both
 * `app/products/[slug]/page.tsx` (legacy, header-based) and
 * `app/tenant-store/[tenant]/[locale]/products/[slug]/page.tsx` (new,
 * params-based, dark-launched). See
 * docs/plans/done/2026-07-12-tenant-cacheable-routing.md §3.6/§9.
 */

/**
 * Fetch the store's layout settings server-side so the client component
 * can gate the ReviewSection on `layout.reviewSection.enabled` without a
 * round-trip. Mirrors the home page pattern. Falls back to defaults if
 * the API call fails — the section will then be hidden (default-off).
 */
export async function fetchProductDetailLayoutSettings(
  storeId: string,
  draftToken?: string
): Promise<StoreLayoutSettings> {
  if (!storeId || storeId === 'demo') return resolveLayoutSettings({});
  try {
    // Page design only: a slow read falls back to the default design, the product still shows.
    const res = await fetchWithDeadline(
      publicLayoutUrl(API_URL, storeId, draftToken),
      draftToken
        ? { cache: 'no-store', deadlineMs: OPTIONAL_READ_DEADLINE_MS }
        : {
            next: { revalidate: 60, tags: [`layout:${storeId}`] },
            deadlineMs: OPTIONAL_READ_DEADLINE_MS,
          }
    );
    if (!res.ok) return resolveLayoutSettings({});
    const json = await res.json();
    return resolveLayoutSettings(json?.data?.layout ?? {});
  } catch {
    return resolveLayoutSettings({});
  }
}

interface ProductData {
  name: string;
  nameAr?: string | null;
  slug: string;
  description?: string;
  descriptionAr?: string;
  metaDescription?: string | null;
  metaDescriptionAr?: string | null;
  metaDescriptionAeo?: string | null;
  metaDescriptionAeoAr?: string | null;
  price: number;
  images?: Array<{ url: string; alt?: string }>;
  categories?: Array<{ category?: { name?: string } }>;
}

export function buildProductMetadata(
  product: ProductData,
  store: Pick<ResolvedStore, 'name' | 'slug' | 'domain'> & { nameAr?: string | null },
  locale: StorefrontLocale = 'en'
): Metadata {
  const { name: storeName, slug: storeSlug, domain: storeDomain } = store;
  // Arabic locale reads the merchant's Arabic name when present — else the
  // English name is what would render (issue #1857: the new AR fallback
  // description interpolated `product.name`/`store.name`, i.e. English text,
  // under `<html lang="ar">`). A blank/whitespace-only Arabic name falls back
  // to the English one rather than rendering an empty title.
  const localizedName = locale === 'ar' ? product.nameAr?.trim() || product.name : product.name;
  const localizedStoreName = locale === 'ar' ? store.nameAr?.trim() || storeName : storeName;
  const title = localizedName;
  // AEO > SEO > plain description (truncated to 160 chars for meta tag).
  // The plain-description fallback must match `locale` too — with only the
  // locale threaded into `pickMetaDescription` fixed, a product with no AEO/SEO
  // copy but a real `descriptionAr` would still fall through to the English
  // `description` field on an Arabic-default store (A1 fix step 5).
  const rawDescription =
    pickMetaDescription(product, locale) ||
    (locale === 'ar' ? product.descriptionAr : product.description);
  const description =
    rawDescription?.slice(0, 160) ||
    (locale === 'ar'
      ? `تسوق ${localizedName} من ${localizedStoreName}. توصيل سريع في مصر.`
      : `Buy ${localizedName} at ${localizedStoreName}. Fast delivery in Egypt.`);
  const ogImage = product.images?.[0]?.url;
  // Platform-path stores need the `/<slug>` prefix (see storeAbsoluteUrl doc
  // comment) — without it, the canonical/og:url pointed at the wrong
  // (store-less) URL for every non-custom-domain store.
  const canonicalUrl = storeAbsoluteUrl(
    { slug: storeSlug, domain: storeDomain },
    `/products/${product.slug}`
  );

  // og:image — the product photo when present, else the store-aware OG card
  // (`/og?slug=`, resolved against the layout's metadataBase) so an imageless
  // product still gets the store's branded preview instead of a blank card.
  const ogImages = buildOgImages(ogImage, storeSlug, localizedStoreName, localizedName);

  return {
    title,
    description,
    alternates: { canonical: canonicalUrl },
    openGraph: {
      title: `${title} | ${localizedStoreName}`,
      description,
      // STORE-QA-49: Next's OpenGraph type has no 'product'; the page itself writes <meta property="og:type"> (see the render).
      locale: locale === 'ar' ? 'ar_EG' : 'en_US',
      url: canonicalUrl,
      ...(ogImages.length ? { images: ogImages } : {}),
    },
    // Without an explicit `twitter` block, Next.js does NOT derive one from
    // the top-level `title`/`description` above — it deep-merges only with
    // the ROOT layout's `twitter` object (which carries the STORE's home
    // description), so every product/bundle page silently showed the
    // store-wide description on Twitter/X and iMessage-style unfurls
    // instead of its own. Explicit block here matches `openGraph` exactly.
    twitter: {
      card: 'summary_large_image',
      title: `${title} | ${localizedStoreName}`,
      description,
      ...(ogImages.length ? { images: [ogImages[0].url] } : {}),
    },
    // product:category / product:price:* are NOT here: `other` renders name=, and Open Graph reads property= (3329).
    // The page writes them as property tags (see the render).
  };
}

/** Statuses that mean "try again" (rate limit, bad gateway, load shed, gateway timeout), not "broken". */
const TRANSIENT_STATUS = new Set([429, 502, 503, 504]);

export async function fetchInitialProduct(
  slug: string,
  store: { id: string; domain?: string },
  /** Editor canvas token: a closed shop's product for its owner, never data-cached (owner-preview-fetch.ts). */
  builderToken?: string
) {
  const storeId = store.id !== 'demo' ? store.id : null;
  if (!storeId) return null;

  // Public endpoint only — storefront SSR is unauthenticated, so the
  // /stores/:id/products/:slug call always 401'd before this fallback.
  // NOTE: network errors intentionally propagate (no try/catch) — a transient
  // fetch failure must 500, not be swallowed into a false 404.
  const request = (fresh: boolean) =>
    fetchWithDeadline(`${API_URL}/public/products/${encodeURIComponent(slug)}`, {
      // the retry skips the data cache so a shed 503 can never be the cached answer
      ...(fresh
        ? { cache: 'no-store' as const }
        : catalogueCache(60, [`products:${store.id}`], builderToken)),
      headers: withOwnerPreview(
        {
          'Content-Type': 'application/json',
          'X-Store-ID': store.id,
          ...(store.domain ? { 'x-store-domain': store.domain } : {}),
        },
        builderToken
      ),
    }).catch(error => {
      // An API that does not answer is the same "try again" screen as a shed 503, never a 404 and never a bare 500.
      if (isDeadlineError(error))
        throw new StoreTemporarilyUnavailableError('product fetch exceeded its deadline');
      throw error;
    });
  let response = await request(false);
  // The API sheds load with a 503 (+ Retry-After) when its DB pool is saturated: one short, bounded retry rides
  // out a burst (audit UI-7: a 500 on a Lamma product page at 16:14 UTC, during a 10-minute load-shed episode).
  if (TRANSIENT_STATUS.has(response.status)) {
    const after = Number(response.headers?.get?.('retry-after'));
    await new Promise(r =>
      setTimeout(r, Math.min(Number.isFinite(after) && after > 0 ? after * 1000 : 300, 1000))
    );
    response = await request(true);
  }
  if (response.status === 404) return null; // definitive miss → caller resolves redirect / 404s
  if (!response.ok) {
    // still shed / unreachable: the shopper gets the "try again" screen (digest -> error.tsx), never a bare 500;
    // never a 404 (that tells Google the product is gone).
    if (TRANSIENT_STATUS.has(response.status))
      throw new StoreTemporarilyUnavailableError(`product fetch failed: ${response.status}`);
    throw new Error(`product fetch failed: ${response.status}`); // anything else (a 500) → let it 500
  }
  const data = await response.json();
  return data?.data?.product ?? null;
}

export async function ProductDetailBody({
  store,
  slug,
  draftToken,
  builderToken,
  locale = 'en',
}: {
  store: ResolvedStore;
  slug: string;
  /** The locale the page's <title>/og resolved to — the JSON-LD must match it (#2196). */
  locale?: StorefrontLocale;
  /** Always `undefined` from the new `tenant-store` tree — see HomePageBody's
   *  doc comment for why Track-A never carries a draft token. */
  draftToken?: string;
  /** Visual builder canvas token (`?_builder=` inside the `?_preview` iframe): renders the page's DRAFT document. */
  builderToken?: string;
}) {
  const [initialProduct, layout, shippingZones, codOffer, instalmentOffer, pageDocument] =
    await Promise.all([
      fetchInitialProduct(slug, store, builderToken),
      fetchProductDetailLayoutSettings(store.id, draftToken),
      // Feeds `offers.shippingDetails` in the Product JSON-LD below. Resolves to
      // [] on any failure, so it can never turn a product page into an error.
      fetchPublicShippingZonesServer(store.id),
      // S-02: the COD half of the trust line, in the server HTML (no post-load shift).
      fetchCodOffer(store),
      // Asks nothing unless the merchant switched the instalment estimate on.
      fetchInstalmentOffer(store),
      // The product page's section document (published, or the draft for the editor canvas); a failure
      // renders today's order.
      fetchPageDocument(store.id, 'product', builderToken),
    ]);

  // Genuine miss on a real store: try to resolve a renamed-slug 308 before
  // giving up. See `storeRedirectUrl`'s doc comment for why the platform
  // `/<slug>` path prefix must be preserved for platform-path stores.
  if (!initialProduct && store.id !== 'demo') {
    const toSlug = await fetchSlugRedirect(store, 'product', slug);
    if (toSlug && toSlug !== slug) {
      // `encodeURIComponent` — the 308 target becomes a `Location` HEADER, and a
      // raw non-ASCII (Arabic) handle there throws
      // `TypeError: Invalid character in header content ["location"]`. The
      // ?category= redirect below already encoded; these path redirects did not.
      permanentRedirect(
        await localizedRedirectUrl(store, `/products/${encodeURIComponent(toSlug)}`)
      );
    }
    notFound();
  }
  // demo store with no product: falls through to the existing behavior
  // below, rendering `ProductDetailClient` with `initialProduct={null}`.

  // Per-product FAQ JSON-LD (separate FAQPage block alongside the Product block)
  const productFaqItems: Array<{ question: string; answer: string }> =
    initialProduct?.faqs?.length > 0
      ? initialProduct.faqs.map((f: { question: string; answer: string }) => ({
          question: f.question,
          answer: f.answer,
        }))
      : [];

  // Build review and aggregateRating inputs for JSON-LD.
  // The API already filtered to status='published' + verifiedPurchase=true
  // — we just map the shape here.
  const reviewsForJsonLd =
    initialProduct?.reviews?.map(
      (r: {
        customer?: { firstName?: string; lastName?: string } | null;
        rating: number;
        body?: string | null;
        createdAt: string;
        language?: string | null;
      }) => ({
        author:
          r.customer?.firstName || r.customer?.lastName
            ? [r.customer.firstName, r.customer.lastName].filter(Boolean).join(' ')
            : 'Verified Buyer',
        rating: r.rating,
        body: r.body ?? '',
        datePublished: new Date(r.createdAt).toISOString().slice(0, 10),
        inLanguage: (r.language as 'en' | 'ar') ?? undefined,
      })
    ) ?? [];

  const aggregateRatingForJsonLd =
    initialProduct?.ratingStats?.ratingCount > 0
      ? {
          ratingValue: initialProduct.ratingStats.ratingAverage ?? 0,
          reviewCount: initialProduct.ratingStats.ratingCount,
        }
      : undefined;

  const jsonLdScripts = initialProduct
    ? [
        productJsonLd(
          {
            ...initialProduct,
            reviews: reviewsForJsonLd.length > 0 ? reviewsForJsonLd : undefined,
            aggregateRating: aggregateRatingForJsonLd,
          },
          store,
          { shippingZones, locale }
        ),
        breadcrumbJsonLd([
          { name: BREADCRUMB_LABELS[locale].home, url: storeAbsoluteUrl(store, '') },
          { name: BREADCRUMB_LABELS[locale].products, url: storeAbsoluteUrl(store, '/products') },
          {
            name: localizedField(initialProduct.name, initialProduct.nameAr, locale),
            url: storeAbsoluteUrl(store, `/products/${initialProduct.slug}`),
          },
        ]),
        ...(productFaqItems.length > 0 ? [faqPageJsonLd(productFaqItems)] : []),
      ]
    : [];

  return (
    <>
      {/* `other` in the metadata renders name=, which crawlers do not read for Open Graph: a real property tag (React hoists it to <head>) */}
      {initialProduct && <meta property="og:type" content="product" />}
      {initialProduct?.categories?.[0]?.category?.name && (
        <meta property="product:category" content={initialProduct.categories[0].category.name} />
      )}
      {initialProduct && (
        <meta property="product:price:amount" content={String(fromMinor(initialProduct.price))} />
      )}
      {initialProduct && <meta property="product:price:currency" content={REGION.currency} />}
      {jsonLdScripts.map((jsonLd, i) => (
        <JsonLd key={i} data={jsonLd} />
      ))}
      <PageDocumentProvider
        kind="product"
        initialDefinition={pageDocument?.definition ?? defaultPageDocument('product')}
        editorMode={pageDocument?.editorMode === true}
        allowedOrigins={allowedParentOrigins()}
      >
        <ProductDetailClient
          initialProduct={initialProduct}
          layout={layout}
          codOffer={codOffer}
          instalmentOffer={instalmentOffer}
          // Canonical, store-aware URL for the share row: real in the server HTML and before hydration.
          shareUrl={
            initialProduct ? storeAbsoluteUrl(store, `/products/${initialProduct.slug}`) : undefined
          }
        />
      </PageDocumentProvider>
    </>
  );
}
