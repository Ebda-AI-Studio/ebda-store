import { BRAND_MARKETING_URL, isBrandHost } from '@ebda/shared';
import { assertImporterUrl } from './url-rules';
import { safeFetchBounded, FetchLimitError } from '../safe-fetch';
import {
  shopifyCollectionSchema,
  shopifyMetaSchema,
  shopifyPageSchema,
  shopifyProductSchema,
  type ShopifyCollection,
  type ShopifyMeta,
  type ShopifyPage,
  type ShopifyProduct,
} from './schemas';

/**
 * Reader for a PUBLIC Shopify storefront (no credentials, no Admin API). Request builders + parsers over `safeFetchBounded`
 * ONLY: https on every hop, SSRF-blocked, 8 s deadline, hard byte cap, JSON content type, no cookies, fixed User-Agent.
 *
 * It does NOT sleep or retry: pacing (about 1 request/second per host), the circuit breaker and `Retry-After` handling belong
 * to the job (PR 2), which knows its own step budget. A failure comes back as a typed `code`, never a thrown string.
 *
 * Measured limits (docs/ebda/research/shopify-public-endpoints.md): `limit` caps at 250, `page=N`, an empty page ends the
 * list, one 250-product page is 1.0 to 1.7 MB.
 */

// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export const IMPORTER_USER_AGENT = `EbdaStoreImporter/1 (+${BRAND_MARKETING_URL}/importer)`;
export const PAGE_SIZE = 250;
/** 1.7 MB measured for 250 products; a 250 x 100-variant page can be several times that. */
// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export const MAX_JSON_BYTES = 8 * 1024 * 1024;
/** Hard ceiling on pages walked for one list (5,000 products at 250 per page = 20 pages; headroom for pages/collections). */
export const MAX_PAGES = 40;

// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export type ShopifyFailureCode =
  | 'INVALID_URL'
  | 'SELF_HOST'
  | 'SSRF_BLOCKED'
  | 'NOT_FOUND'
  | 'BLOCKED'
  | 'RATE_LIMITED'
  | 'PASSWORD_PROTECTED'
  | 'NOT_SHOPIFY'
  | 'BODY_TOO_LARGE'
  | 'SOURCE_ERROR';

// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export type ShopifyResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: ShopifyFailureCode; detail: string; retryAfterSec?: number };

/**
 * Reduce what the merchant pasted to a bare https origin. Accepts `shop.com`, `https://shop.com/products/x?y=1`; refuses other
 * schemes, credentials, ports other than 443, IP literals and Ebda's own hosts. DNS / private-range checks happen at fetch time.
 */
// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export function normalizeShopifyOrigin(
  input: string
): ShopifyResult<{ origin: string; host: string }> {
  const t = (input ?? '').trim();
  if (!t || t.length > 2048) return fail('INVALID_URL', 'empty or too long');
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`);
  } catch {
    return fail('INVALID_URL', 'not a URL');
  }
  if (u.protocol !== 'https:') return fail('INVALID_URL', 'only https is accepted');
  if (u.username || u.password) return fail('INVALID_URL', 'credentials in URL');
  if (u.port && u.port !== '443') return fail('INVALID_URL', 'custom port');
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host.includes('.') || /^[\d.]+$/.test(host) || host.includes(':'))
    return fail('INVALID_URL', 'not a domain name');
  if (isBrandHost(host)) return fail('SELF_HOST', host);
  return { ok: true, data: { origin: `https://${host}`, host } };
}

export const urls = {
  meta: (origin: string) => `${origin}/meta.json`,
  products: (origin: string, page: number) =>
    `${origin}/products.json?limit=${PAGE_SIZE}&page=${page}`,
  collections: (origin: string, page: number) =>
    `${origin}/collections.json?limit=${PAGE_SIZE}&page=${page}`,
  collectionProducts: (origin: string, handle: string, page: number) =>
    `${origin}/collections/${encodeURIComponent(handle)}/products.json?limit=${PAGE_SIZE}&page=${page}`,
  pages: (origin: string, page: number) => `${origin}/pages.json?limit=${PAGE_SIZE}&page=${page}`,
};

function fail<T = never>(
  code: ShopifyFailureCode,
  detail: string,
  retryAfterSec?: number
): ShopifyResult<T> {
  return { ok: false, code, detail, ...(retryAfterSec !== undefined ? { retryAfterSec } : {}) };
}

async function getJson(url: string): Promise<ShopifyResult<unknown>> {
  let res;
  try {
    res = await safeFetchBounded(
      url,
      {
        maxBytes: MAX_JSON_BYTES,
        contentTypes: ['application/json'],
        httpsOnly: true,
        assertUrl: assertImporterUrl, // the same port / own-host rule on every redirect hop of the catalogue reads
      },
      { headers: { 'user-agent': IMPORTER_USER_AGENT, accept: 'application/json' } }
    );
  } catch (err) {
    if (err instanceof FetchLimitError) {
      if (err.code === 'BODY_TOO_LARGE') return fail('BODY_TOO_LARGE', err.message);
      if (err.code === 'TIMEOUT') return fail('SOURCE_ERROR', err.message);
      if (err.finalUrl.includes('/password'))
        return fail('PASSWORD_PROTECTED', 'storefront is password protected');
      // HTML where JSON was expected: a password page, a headless storefront or a non-Shopify site.
      return fail('NOT_SHOPIFY', err.message);
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.startsWith('SSRF_BLOCKED')) return fail('SSRF_BLOCKED', msg);
    return fail('SOURCE_ERROR', msg.slice(0, 200));
  }
  if (res.finalUrl.includes('/password'))
    return fail('PASSWORD_PROTECTED', 'storefront is password protected');
  if (res.status === 404) return fail('NOT_FOUND', url.split('?')[0]);
  if (res.status === 401 || res.status === 403) return fail('BLOCKED', `HTTP ${res.status}`);
  if (res.status === 429 || res.status === 430) {
    const ra = Number.parseInt(res.headers.get('retry-after') ?? '', 10);
    return fail(
      'RATE_LIMITED',
      `HTTP ${res.status}`,
      Number.isFinite(ra) && ra > 0 ? Math.min(ra, 600) : 30
    );
  }
  if (res.status < 200 || res.status >= 300) return fail('SOURCE_ERROR', `HTTP ${res.status}`);
  try {
    return { ok: true, data: JSON.parse(new TextDecoder().decode(res.body)) };
  } catch {
    return fail('NOT_SHOPIFY', 'body is not JSON');
  }
}

// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export interface ShopifyIdentity {
  /** Stable source identity for idempotency: Shopify's numeric shop id, NOT the pasted host (a shop has several hosts). */
  shopId: string;
  name: string;
  myshopifyDomain: string | null;
  /** Upper-case ISO code from `meta.json`, or `null` = unknown (publishing stays blocked). Never defaulted. */
  currency: string | null;
  /** `published_products_count` when the shop reports it; an estimate for the preview. */
  productCount: number | null;
  country: string | null;
}

// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export async function fetchShopMeta(origin: string): Promise<ShopifyResult<ShopifyIdentity>> {
  const r = await getJson(urls.meta(origin));
  if (!r.ok) return r;
  const parsed = shopifyMetaSchema.safeParse(r.data);
  if (!parsed.success) return fail('NOT_SHOPIFY', 'meta.json is not a Shopify shop document');
  return { ok: true, data: identityFromMeta(parsed.data) };
}

// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export function identityFromMeta(m: ShopifyMeta): ShopifyIdentity {
  const cur = (m.currency ?? '').trim().toUpperCase();
  return {
    shopId: m.id,
    name: m.name,
    myshopifyDomain: m.myshopify_domain ?? null,
    currency: /^[A-Z]{3}$/.test(cur) ? cur : null,
    productCount: m.published_products_count ?? null,
    country: m.country ?? null,
  };
}

// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export interface ParsedPage<T> {
  items: T[];
  /** Items that failed validation: a skip with a reason, never a failed run. `id` is whatever could be read. */
  invalid: Array<{ index: number; id: string | null; issue: string }>;
  /** Raw array length: `0` ends pagination (an empty page is `{"products":[]}`). */
  rawCount: number;
}

function parseList<T>(
  data: unknown,
  key: string,
  schema: {
    safeParse: (
      v: unknown
    ) =>
      | { success: true; data: T }
      | { success: false; error: { issues: Array<{ path: PropertyKey[]; message: string }> } };
  }
): ShopifyResult<ParsedPage<T>> {
  const list = (data as Record<string, unknown> | null)?.[key];
  if (!Array.isArray(list)) return fail('NOT_SHOPIFY', `response has no "${key}" array`);
  const items: T[] = [];
  const invalid: ParsedPage<T>['invalid'] = [];
  // At most one page's worth of entries is read, whatever the feed sends (a hostile feed cannot make one step unbounded).
  list.slice(0, PAGE_SIZE).forEach((raw, index) => {
    const p = schema.safeParse(raw);
    if (p.success) items.push(p.data);
    else {
      const rid = (raw as { id?: unknown } | null)?.id;
      const issue = p.error.issues[0];
      invalid.push({
        index,
        id: typeof rid === 'number' || typeof rid === 'string' ? String(rid) : null,
        issue: `${issue?.path.map(String).join('.') ?? ''}: ${issue?.message ?? 'invalid'}`.slice(
          0,
          200
        ),
      });
    }
  });
  return { ok: true, data: { items, invalid, rawCount: list.length } };
}

async function fetchList<T>(
  url: string,
  key: string,
  schema: Parameters<typeof parseList<T>>[2]
): Promise<ShopifyResult<ParsedPage<T>>> {
  const r = await getJson(url);
  return r.ok ? parseList<T>(r.data, key, schema) : r;
}

// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export const fetchProductsPage = (
  origin: string,
  page: number
): Promise<ShopifyResult<ParsedPage<ShopifyProduct>>> =>
  fetchList(urls.products(origin, page), 'products', shopifyProductSchema);
// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export const fetchCollectionsPage = (
  origin: string,
  page: number
): Promise<ShopifyResult<ParsedPage<ShopifyCollection>>> =>
  fetchList(urls.collections(origin, page), 'collections', shopifyCollectionSchema);
/** Membership of one collection: ids only matter, but the feed returns full products (up to 1 MB a page): the job uses `id` + `handle`. */
// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export const fetchCollectionProductsPage = (
  origin: string,
  handle: string,
  page: number
): Promise<ShopifyResult<ParsedPage<ShopifyProduct>>> =>
  fetchList(urls.collectionProducts(origin, handle, page), 'products', shopifyProductSchema);
// pq-allow(unused-export): consumed by the import job in the next PR; unit-tested here
export const fetchPagesPage = (
  origin: string,
  page: number
): Promise<ShopifyResult<ParsedPage<ShopifyPage>>> =>
  fetchList(urls.pages(origin, page), 'pages', shopifyPageSchema);
