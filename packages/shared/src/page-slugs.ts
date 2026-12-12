/**
 * Custom pages: the ONE list of standard pages and the ONE slug rule. The API (delete guard, public list),
 * the merchant admin (no Delete button, slug field) and the storefront (/pages/<slug> never serves these)
 * all import from here, so a standard page added in one place cannot be served or deleted in another.
 */

/** Standard pages: a store admin may edit them but never delete them; they have their own storefront routes. */
export const PROTECTED_PAGE_SLUGS: readonly string[] = [
  'home',
  'about',
  'privacy',
  'terms',
  'shipping',
  'faq',
  'legal',
  'returns',
  'refund',
  'cookies',
  'contact',
];

/** Same alphabet the product slug uses (Arabic letters kept), 1-64 chars, no leading/trailing dash. */
export const PAGE_SLUG_REGEX = /^[a-z0-9؀-ۿ](?:[a-z0-9؀-ۿ-]{0,62}[a-z0-9؀-ۿ])?$/;

export const isProtectedPageSlug = (slug: string): boolean =>
  PROTECTED_PAGE_SLUGS.includes(slug.trim().toLowerCase());
