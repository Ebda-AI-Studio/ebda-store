/**
 * An About page nobody wrote (3413): no published About page with content blocks and no store description, so the page
 * is the platform's one default sentence. The storefront drops its main-menu link (and the sitemap its entry) by
 * reading `about` in `disabledCmsSlugs`, the same list a merchant's «show on storefront: off» already feeds.
 */
export function withUnwrittenAbout(
  disabledCmsSlugs: string[],
  about: { published: boolean; hasBlocks: boolean },
  store: { description?: string | null; descriptionAr?: string | null }
): string[] {
  if (disabledCmsSlugs.includes('about')) return disabledCmsSlugs;
  const hasStoreText = !!(store.description?.trim() || store.descriptionAr?.trim());
  if (hasStoreText || (about.published && about.hasBlocks)) return disabledCmsSlugs;
  return [...disabledCmsSlugs, 'about'];
}

/** A page's block columns hold text when either language has at least one block. */
export function hasContentBlocks(...columns: unknown[]): boolean {
  return columns.some(c => Array.isArray(c) && c.length > 0);
}
