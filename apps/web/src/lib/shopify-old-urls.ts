/**
 * Old Shopify storefront URLs a merchant's customers and search engines still hold, after the shop moved here:
 * `/collections`, `/collections/<handle>`, `/collections/<handle>/products/<product>` and `/policies/<name>`.
 * Pure rules (no request context, no lookup): the middleware answers one permanent redirect to the storefront's own page
 * and that page's existing slug redirect leads a renamed handle on to its new place. No page route exists for these (a
 * page entry cost the storefront Worker about 17 KB each).
 */

/** Shopify's built-in "everything" collections: they are not categories, they mean the whole catalogue. */
const WHOLE_CATALOGUE = new Set(['all', 'frontpage']);

/** Shopify's policy page names and the page of the storefront that answers the same question. */
const POLICY_PAGES: Record<string, string> = {
  'refund-policy': '/returns',
  'privacy-policy': '/privacy',
  'terms-of-service': '/terms',
  'shipping-policy': '/shipping',
  'contact-information': '/contact',
};

const OLD_URL =
  /^\/(?:(ar|en)\/)?(collections|policies)(?:\/([^/]+))?(?:\/products\/([^/]+))?\/?$/i;

/** One path segment, decoded; null when it is not valid percent-encoding or carries a separator/control character. */
function segment(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const s = decodeURIComponent(raw);
    return s && !/[/\\\u0000-\u001f]/.test(s) ? s : null;
  } catch {
    return null;
  }
}

/**
 * Where an old Shopify path goes, or null when the path is not one of them (or its name has no target: it stays a normal
 * 404). `location` is a path on this host with the original query kept; `locale` is the language prefix of the request
 * (kept by the caller when the store serves language prefixes: a redirect never strips one).
 */
export function oldShopifyRedirect(
  pathname: string,
  search: string
): { location: string; locale: 'ar' | 'en' | null } | null {
  const m = OLD_URL.exec(pathname);
  if (!m) return null;
  const locale = m[1] ? (m[1].toLowerCase() as 'ar' | 'en') : null;
  const kind = m[2].toLowerCase();
  const first = m[3];
  const second = m[4];
  let target: string | null = null;
  if (kind === 'policies') {
    const name = segment(first);
    if (
      second === undefined &&
      name !== null &&
      Object.prototype.hasOwnProperty.call(POLICY_PAGES, name)
    )
      target = POLICY_PAGES[name];
  } else if (first === undefined) {
    target = '/products';
  } else {
    const handle = segment(first);
    if (handle !== null) {
      if (second !== undefined) {
        const product = segment(second);
        if (product !== null) target = `/products/${encodeURIComponent(product)}`;
      } else if (WHOLE_CATALOGUE.has(handle)) target = '/products';
      else target = `/products?category=${encodeURIComponent(handle)}`;
    }
  }
  if (target === null) return null;
  // the original query stays; a category link already carries `category=`, which the original query must not duplicate
  const extra = search.startsWith('?') ? search.slice(1) : search;
  const location = extra ? `${target}${target.includes('?') ? '&' : '?'}${extra}` : target;
  return { location, locale };
}
