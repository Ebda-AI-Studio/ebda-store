/**
 * The store id an admin URL points into: `/stores/<id>/...` gives `<id>`. `/stores/new` (the creation flow) and the
 * literal `[id]` route token name NO store yet, so the sidebar and the bottom bar must not link into one (3351:
 * they led to /stores/new/products, "This store was not found").
 */
export function storeIdFromPath(pathname: string): string | null {
  const id = pathname.match(/^\/stores\/([^/]+)/)?.[1];
  return id && id !== 'new' && id !== '[id]' ? id : null;
}
