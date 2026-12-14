/**
 * Catalogue fetches of the editor canvas (CLOSED-SHOP-OWNER-PREVIEW-1).
 *
 * Inside the editor iframe the storefront holds the canvas token (`?_builder=`, verified by the API). Forwarding it on
 * the catalogue reads lets the API answer a CLOSED shop's products and categories to its owner; for an open shop the
 * answer is the same as without it. Such a read is never put in the Next data cache (`no-store`): the cache entry would
 * hold a closed shop's catalogue under a key a later render could reach. Without a token nothing changes.
 */
export const OWNER_PREVIEW_HEADER = 'x-builder-preview-token';

/** The store headers plus the canvas token when there is one. */
export function withOwnerPreview(
  headers: Record<string, string>,
  builderToken?: string | null
): Record<string, string> {
  return builderToken ? { ...headers, [OWNER_PREVIEW_HEADER]: builderToken } : headers;
}

/** The cache options of a catalogue read: the usual tagged revalidate, or `no-store` for the canvas. */
export function catalogueCache(
  revalidate: number,
  tags: string[] | undefined,
  builderToken?: string | null
): { cache: 'no-store' } | { next: { revalidate: number; tags?: string[] } } {
  if (builderToken) return { cache: 'no-store' };
  return { next: tags ? { revalidate, tags } : { revalidate } };
}
