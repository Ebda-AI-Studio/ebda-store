/**
 * Old Shopify storefront URLs a merchant's customers and search engines still hold, after the shop moved here:
 * `/collections/<handle>`, `/collections/all`, `/collections/<handle>/products/<product>` and `/policies/<name>`.
 * Pure target rules (no request context), so one unit test pins them; the route files only look the slug up and redirect.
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

export function policyTarget(name: string): string | null {
  return Object.prototype.hasOwnProperty.call(POLICY_PAGES, name) ? POLICY_PAGES[name] : null;
}

/** The path (with query) an old collection handle lands on; `categorySlug` is the redirect-resolved slug, if there is one. */
export function collectionTarget(handle: string, categorySlug: string | null): string {
  if (WHOLE_CATALOGUE.has(handle)) return '/products';
  return `/products?category=${encodeURIComponent(categorySlug ?? handle)}`;
}

export function productTarget(handle: string, productSlug: string | null): string {
  return `/products/${encodeURIComponent(productSlug ?? handle)}`;
}
