import type { MetadataRoute } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { resolveDefaultLanguage } from '@ebda/shared';
import { API_URL } from '../lib/api';
import { hidesFromSearch } from '../lib/hide-from-search';
import { classifyResolve } from '../lib/store-indexing';
import { fetchWithDeadline, isDeadlineError, READ_DEADLINE_MS } from '../lib/fetch-deadline';
import { encodeUrlPath } from '../lib/url-path-encode';
import { resolveStoreByDomain, StoreTemporarilyUnavailableError } from '../lib/store-resolver';
import { resolveBottomBar } from '../templates/shared/display-helpers';
import {
  localePathsOn,
  localeAlternates,
  prefixedPath,
  storeKeyForHost,
  type PathLocale,
} from '../lib/locale-paths';

// Static page slugs that exist for every store (per-tenant rewrite).
const STORE_STATIC_PAGES: Array<{ path: string; priority: number; freq: 'monthly' | 'weekly' }> = [
  { path: '', priority: 1.0, freq: 'weekly' }, // store home
  { path: '/products', priority: 0.9, freq: 'weekly' },
  { path: '/categories', priority: 0.8, freq: 'weekly' },
  { path: '/about', priority: 0.5, freq: 'monthly' },
  { path: '/contact', priority: 0.5, freq: 'monthly' },
  { path: '/faq', priority: 0.4, freq: 'monthly' },
  { path: '/how-to-guides', priority: 0.5, freq: 'monthly' },
  { path: '/shipping', priority: 0.4, freq: 'monthly' },
  { path: '/returns', priority: 0.4, freq: 'monthly' },
  { path: '/privacy', priority: 0.3, freq: 'monthly' },
  { path: '/terms', priority: 0.3, freq: 'monthly' },
];

type StoreListEntry = {
  id: string;
  slug: string;
  /** Store status: a suspended store serves the maintenance page, so its sitemap is a 404 (Ruling ROBOTS-CLOSED-1). */
  status?: string;
  /** The demo showroom (Ruling B1-14): listed nowhere. */
  isDemo?: boolean;
  /** The merchant switched on "hide from search engines": nothing to submit. */
  hidden?: boolean;
  /** `settings.defaultLanguage`: the x-default of a store that has language-in-URL ON (LOCALE-PATHS-1). */
  defaultLanguage?: string;
  /** CMS pages the merchant turned off: the same list the footer reads, they answer 410 (so are never listed). */
  disabledCmsSlugs?: string[];
  /** Feature flags: a store without `returns` hides its returns page (footerDisabledSlugs in ShopChrome). */
  enabledFeatures?: string[];
};

type ProductEntry = {
  slug: string;
  updatedAt?: string;
  createdAt?: string;
};

/**
 * The API that a sitemap enumerates could not be asked (#2127). Thrown rather
 * than degraded to an empty list: a 200 with an empty `<urlset/>` makes Google
 * Search Console record "0 discovered URLs" and replace its last-good state,
 * while a 5xx makes it retry and keep the previous sitemap. "Could not ask" is
 * kept distinct from a genuinely empty answer (zero stores / zero products),
 * the same contract `fetchCategories` in llms.txt/route.ts follows.
 */
class SitemapSourceUnavailableError extends Error {
  constructor(detail: string) {
    super(`sitemap source unavailable: ${detail}`);
    this.name = 'SitemapSourceUnavailableError';
  }
}
/**
 * Resolve a custom-domain host (e.g. `demo-shop.example`) to its owning
 * store via the dedicated /public/store/resolve endpoint. Returns null
 * when the host isn't a known custom domain (e.g. platform path,
 * preview deploy host, direct IP hit).
 */
async function resolveStoreByHost(host: string): Promise<StoreListEntry | null> {
  if (!host) return null;
  // R1 (2026-11-17): this used to call `/public/store/resolve` with a bare fetch, so a cold API (3-8 s, or a 429 / 5xx on the
  // first hit after an idle gap) failed the render with a 500 on a custom domain's FIRST sitemap request, while the nine
  // that followed were fine. The storefront's own resolver is the one owner of host resolution (Ruling
  // RESOLVE-BULLETPROOF-1): memory + durable last-known-good copy (epoch-checked, so a purged or suspended store is never
  // served), one retry, stale-if-error. A definitive 404 still means "no store owns this host" (null); "could not ask" is
  // still a failed render, never an empty or platform sitemap (#2127), and the edge answers it 503 + Retry-After.
  try {
    const store = await resolveStoreByDomain(host);
    if (!store) return null;
    if (!store.id || !store.slug) return null;
    return {
      id: store.id,
      slug: store.slug,
      status: typeof store.status === 'string' ? store.status : undefined,
      isDemo: store.isDemo === true,
      hidden: hidesFromSearch(store),
      defaultLanguage: (store.settings as { defaultLanguage?: string } | undefined)
        ?.defaultLanguage,
      disabledCmsSlugs: store.disabledCmsSlugs,
      enabledFeatures: store.enabledFeatures,
    };
  } catch (error) {
    if (error instanceof SitemapSourceUnavailableError) throw error;
    const detail =
      error instanceof StoreTemporarilyUnavailableError ? error.message : 'network error';
    throw new SitemapSourceUnavailableError(`host resolve → ${detail}`);
  }
}

/**
 * The merchant-switchable pages (the four policies and the About page) a store really serves. Same source as the footer links (`resolveBottomBar` over the store's
 * `disabledCmsSlugs`, plus `returns` off when the returns feature is known to be off): a page the merchant disabled
 * answers 410, so listing it would tell crawlers a dead URL exists.
 */
function legalPagesServed(tenant: StoreListEntry): Set<string> {
  const bar = resolveBottomBar(undefined, '', false, tenant.disabledCmsSlugs, 0);
  const returnsFeatureOff =
    Array.isArray(tenant.enabledFeatures) && !tenant.enabledFeatures.includes('returns');
  const served = new Set<string>();
  if (bar.privacyEnabled) served.add('/privacy');
  if (bar.termsEnabled) served.add('/terms');
  if (bar.shippingEnabled) served.add('/shipping');
  if (bar.returnsEnabled && !returnsFeatureOff) served.add('/returns');
  // About is a CMS page too (CmsPageContent slug="about"): switched off in /content it answers 410, same as the policies.
  if (!tenant.disabledCmsSlugs?.includes('about')) served.add('/about');
  return served;
}

const LEGAL_PAGE_PATHS = new Set(['/privacy', '/terms', '/shipping', '/returns', '/about']);

/**
 * Fetch a store's published products, paginated. The API hard-clamps
 * `limit` at 100 (`ProductService.listPublic`: `Math.min(100, ...)`) — the
 * old single `?limit=1000` request silently got page 1 of 100, so any
 * catalog past 100 products was absent from the sitemap (audit-followup
 * #1147/#1163; live-verified: demo-store returned 100 of 160). Loop pages at
 * the real clamp until `meta.totalPages` is exhausted, bounded by
 * `maxPages` so the master branch's fan-out can't blow the Worker's
 * 1000-subrequest ceiling. Truncation past the bound is logged, never
 * silent.
 */
async function fetchProducts(storeId: string, maxPages: number): Promise<ProductEntry[]> {
  const products: ProductEntry[] = [];
  let page = 1;
  while (page <= maxPages) {
    const res = await fetchWithDeadline(
      `${API_URL}/public/products?page=${page}&limit=100&status=published&storeId=${storeId}&facets=0`,
      {
        headers: { 'Content-Type': 'application/json', 'X-Store-ID': storeId },
        // The 1-hour TTL is the floor, not the control: the tag lets a product
        // save refresh the sitemap immediately instead of up to an hour later.
        // Kept from main — the pagination rewrite on this branch dropped it,
        // and taking either side of the conflict whole would have lost one of
        // the two fixes.
        next: { revalidate: 3600, tags: [`products:${storeId}`] },
      }
    ).catch(error => {
      // A page that never answers is the same "could not ask" as a non-2xx below.
      if (isDeadlineError(error)) return null;
      throw error;
    });
    // A page that never answers is "could not ask" on EVERY page: a 200 sitemap with the later products missing would be
    // taken by Google as the truth (a failed non-2xx answer on a later page keeps what was fetched, as before).
    if (!res) throw new SitemapSourceUnavailableError(`products page ${page} → deadline`);
    if (!res.ok) {
      // Page 1 is "could not ask" — the caller decides (the tenant branch
      // fails the render; the master fan-out degrades that one store to
      // static pages and counts it). A later page keeps what was fetched.
      if (page === 1) {
        throw new SitemapSourceUnavailableError(`products page 1 → HTTP ${res.status}`);
      }
      break;
    }
    const data = await res.json();
    // Keep only the three fields the sitemap reads (#1290). The API returns
    // the full storefront payload (descriptions, images, variants, store) —
    // retaining it for up to 200 stores x 300 products is what pushes a
    // master render toward the Worker's 128 MB isolate limit.
    const batch: ProductEntry[] = data?.data?.products ?? [];
    for (const p of batch) {
      products.push({ slug: p.slug, updatedAt: p.updatedAt, createdAt: p.createdAt });
    }
    const totalPages = data?.data?.meta?.totalPages ?? 1;
    if (page >= totalPages) break;
    if (page === maxPages && totalPages > maxPages) {
      console.warn('sitemap: product pagination capped for store', {
        storeId,
        fetchedPages: maxPages,
        totalPages,
      });
    }
    page += 1;
  }
  return products;
}

type BundleEntry = { slug: string };

/**
 * Fetch a store's purchasable bundles for the sitemap. Unlike
 * `fetchProducts`, this is deliberately a SINGLE, unpaginated request:
 * `GET /stores/public/:storeId/bundles` (bundle.routes.ts) has no `limit`
 * param and no pagination — a merchant hand-curates a small set of bundles
 * (see that route's own doc comments), so one request per store is already
 * bounded, unlike an unbounded product dump would be. `bundles` is in NO
 * plan baseline (see plan-baselines.ts), so for the overwhelming majority
 * of stores this 403s (`FEATURE_DISABLED`) and resolves to `[]` — that's
 * the expected, non-exceptional case here, so (unlike the product
 * pagination cap above) it is NOT logged.
 */
async function fetchBundles(storeId: string): Promise<BundleEntry[]> {
  try {
    const res = await fetchWithDeadline(`${API_URL}/stores/public/${storeId}/bundles`, {
      deadlineMs: READ_DEADLINE_MS,
      next: { revalidate: 3600, tags: [`products:${storeId}`] },
      headers: { 'Content-Type': 'application/json' },
    });
    if (!res.ok) return [];
    const data = await res.json();
    const bundles: BundleEntry[] = data?.data?.bundles ?? [];
    return bundles.map(b => ({ slug: b.slug })); // slug is all the sitemap reads (#1290)
  } catch (error) {
    // A non-2xx answer is "no bundles" by design; a read that never answers is "could not ask", never a 200 without them.
    if (isDeadlineError(error)) throw new SitemapSourceUnavailableError('bundles → deadline');
    return [];
  }
}

type CustomPageEntry = { slug: string; updatedAt?: string };

/**
 * A store's published custom pages (`/pages/<slug>`). One bounded request; a failure degrades to "no custom pages" like
 * bundles (the products request is the one that must 5xx the sitemap).
 */
async function fetchCustomPages(storeId: string): Promise<CustomPageEntry[]> {
  try {
    const res = await fetchWithDeadline(`${API_URL}/public/${storeId}/pages`, {
      deadlineMs: READ_DEADLINE_MS,
      next: { revalidate: 3600, tags: [`pages:${storeId}`] },
      headers: { 'X-Store-ID': storeId },
    });
    if (!res.ok) return [];
    const pages: CustomPageEntry[] = (await res.json())?.data?.pages ?? [];
    return pages.map(p => ({ slug: p.slug, updatedAt: p.updatedAt }));
  } catch (error) {
    if (isDeadlineError(error)) throw new SitemapSourceUnavailableError('custom pages → deadline');
    return [];
  }
}

/**
 * The custom-domain branch of `sitemap()`: ONE store's URLs, rooted at its
 * own host (see `sitemap()`'s doc comment for why). Extracted unchanged from
 * `sitemap()` (issue 1549) — tests/unit/sitemap-fanout.test.ts covers both
 * branches.
 */
async function buildTenantSitemap(
  requestHost: string,
  storeId: string,
  now: Date,
  /** The store's default language when it has language-in-URL ON (LOCALE-PATHS-1), else undefined. */
  localeDefault?: PathLocale,
  /** The legal pages the store serves (a merchant-disabled one answers 410 and is left out); all when omitted. */
  legalServed?: ReadonlySet<string>
): Promise<MetadataRoute.Sitemap> {
  const base = `https://${requestHost}`;
  /** One URL per language, each naming both (and x-default) when the store has locale paths; else the one URL. */
  const pageEntries = (
    rawPath: string,
    lastModified: Date,
    changeFrequency: 'weekly' | 'monthly',
    priority: number
  ): MetadataRoute.Sitemap => {
    // ONE place: every `<loc>` and every hreflang alternate below is built from this encoded path, so a slug with
    // non-ASCII characters cannot go out raw in either of them (sitemap percent-encoding, 2026-12-29).
    const path = encodeUrlPath(rawPath);
    if (!localeDefault)
      return [{ url: `${base}${path || '/'}`, lastModified, changeFrequency, priority }];
    return (['ar', 'en'] as const).map(locale => ({
      url: `${base}${prefixedPath(locale, path || '/')}`,
      lastModified,
      changeFrequency,
      priority,
      alternates: {
        languages: localeAlternates({ origin: base, path, locale, defaultLocale: localeDefault })
          .languages,
      },
    }));
  };
  // Single store, own domain: up to 10 pages x 100 = 1000 product URLs,
  // plus 1 unpaginated bundle-list request (see fetchBundles) — 12
  // subrequests worst case, nowhere near any Worker limit.
  const [products, bundles, customPages] = await Promise.all([
    // No catch (#2127): a products outage must 5xx this merchant's own
    // sitemap, not publish it with every product URL missing.
    fetchProducts(storeId, 10),
    fetchBundles(storeId),
    fetchCustomPages(storeId),
  ]);
  const entries: MetadataRoute.Sitemap = [];
  for (const page of STORE_STATIC_PAGES) {
    if (legalServed && LEGAL_PAGE_PATHS.has(page.path) && !legalServed.has(page.path)) continue;
    entries.push(...pageEntries(page.path, now, page.freq, page.priority));
  }
  for (const product of products) {
    entries.push(
      ...pageEntries(
        `/products/${product.slug}`,
        product.updatedAt
          ? new Date(product.updatedAt)
          : product.createdAt
            ? new Date(product.createdAt)
            : now,
        'weekly',
        0.7
      )
    );
  }
  for (const cp of customPages) {
    entries.push(
      ...pageEntries(
        `/pages/${cp.slug}`,
        cp.updatedAt ? new Date(cp.updatedAt) : now,
        'monthly',
        0.4
      )
    );
  }
  // No `updatedAt` on the bundle-list response (it's the pre-filtered,
  // customer-facing shape — see PublicBundle) — `now` is an acceptable
  // freshness signal for a merchant-curated set this small.
  //
  // The `/bundles` index itself is NOT in `STORE_STATIC_PAGES` (unlike
  // `/products`/`/categories`, which every store has) — it 404s for a
  // store without the `bundles` feature (see `BundlesPageBody`'s
  // 403-means-404 treatment), so it's only listed when `bundles` is
  // non-empty, exactly like the ShopChrome nav entry's own gating.
  if (bundles.length > 0) {
    entries.push({
      url: `${base}/bundles`,
      lastModified: now,
      changeFrequency: 'weekly',
      priority: 0.6,
    });
  }
  for (const bundle of bundles) {
    entries.push({
      url: `${base}${encodeUrlPath(`/bundles/${bundle.slug}`)}`,
      lastModified: now,
      changeFrequency: 'weekly',
      priority: 0.6,
    });
  }
  return entries;
}

/**
 * Per-store sitemap, keyed on the request HOST.
 *
 * Every store has its own host, and `/sitemap.xml` on that host lists ONLY that
 * store's URLs, rooted at that host:
 *
 *   - `amelia.ebda.app` / `demo-shop.example` (a store host)
 *     → ONLY that store's URLs, submitted to that merchant's GSC property
 *   - `ebda.app` and other platform hosts
 *     → no store, nothing to list: an empty sitemap (the marketing site owns
 *       its own). There is NO master sitemap fanning out over every store under
 *       `/<slug>/…` — that path-based layout is gone.
 *   - a store host that resolves to no store
 *     → 404, never another store's URLs
 *   - the demo showroom (`isDemo`) or a store hidden from search engines → an empty sitemap (noindex, Ruling B1-14)
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date();

  // `x-store-domain` is the canonical request host, asserted by middleware for
  // `<slug>.ebda.app` and custom domains and ABSENT on platform hosts.
  const storeHost = (await headers()).get('x-store-domain')?.toLowerCase() ?? '';
  if (!storeHost) return [];

  // Ask the API which store owns this host. A definitive miss is a 404; "could
  // not ask" throws (SitemapSourceUnavailableError → 5xx, so Google keeps its
  // last-good copy).
  const tenant = await resolveStoreByHost(storeHost);
  if (!tenant || classifyResolve(200, { status: tenant.status }) === 'closed') notFound();
  // The demo showroom is noindex (Ruling B1-14): nothing to submit.
  // A store hidden from search engines by its merchant lists no URLs either.
  if (tenant.isDemo || tenant.hidden) return [];
  return buildTenantSitemap(
    storeHost,
    tenant.id,
    now,
    localePathsOn(storeKeyForHost(storeHost))
      ? resolveDefaultLanguage(tenant.defaultLanguage)
      : undefined,
    legalPagesServed(tenant)
  );
}
