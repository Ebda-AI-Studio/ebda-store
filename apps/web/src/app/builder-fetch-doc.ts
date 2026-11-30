import type { BlockNode, PageDefinition, SectionNode } from '@ebda/shared';

/**
 * The document with every section and block un-hidden, used ONLY to decide what the builder canvas
 * fetches. Hidden nodes are skipped by the render, but the editor can un-hide one at any time over
 * postMessage without a reload, so its products / testimonials / tags must already be loaded
 * (otherwise an un-hidden section reappears empty). Pure; never mutates the input.
 */
export function unhideForFetch(def: PageDefinition): PageDefinition {
  const blocks = (bs: BlockNode[] | undefined) =>
    bs?.map(b => (b.hidden === true ? { ...b, hidden: false } : b));
  const node = (n: SectionNode): SectionNode => ({
    ...n,
    ...(n.hidden === true ? { hidden: false } : {}),
    ...(n.blocks ? { blocks: blocks(n.blocks) } : {}),
  });
  return {
    ...def,
    sections: def.sections.map(node),
    sectionGroups: {
      ...def.sectionGroups,
      header: def.sectionGroups.header.map(node),
      footer: def.sectionGroups.footer.map(node),
    },
  };
}

/** Refs of the document-only product sections (category slug → fetch cap, product ids),
 *  including every shop-the-look `look` block's pieces (loaded into `extraProducts`). */
export function documentSectionRefs(def: PageDefinition | undefined): {
  categories: Array<[string, number]>;
  productIds: string[];
  newest: number;
  bestSellers: number;
  /** A document section reads the `on_sale` source (Phase B2): load the deals row. */
  onSale: boolean;
} {
  const categories: Array<[string, number]> = [];
  const productIds: string[] = [];
  let newest = 0;
  let bestSellers = 0;
  let onSale = false;
  for (const n of def?.sections ?? []) {
    if (n.hidden === true) continue;
    // Shop-the-look pieces and routine-step products (Phase B3) are product refs held in blocks.
    if (n.type === 'shop-the-look' || n.type === 'steps') {
      for (const b of n.blocks ?? []) {
        const ids = (b.settings as { productIds?: unknown }).productIds;
        if (b.hidden !== true && Array.isArray(ids))
          for (const id of ids) if (typeof id === 'string') productIds.push(id);
      }
      continue;
    }
    if (n.type !== 'featured-collection' && n.type !== 'product-spotlight') continue;
    const s = n.settings as {
      productSource?: string;
      categorySlug?: unknown;
      manualProductIds?: unknown;
    };
    if (s.productSource === 'category' && typeof s.categorySlug === 'string' && s.categorySlug)
      categories.push([s.categorySlug, 24]);
    if (s.productSource === 'manual' && Array.isArray(s.manualProductIds))
      for (const id of s.manualProductIds) if (typeof id === 'string') productIds.push(id);
    const limit = Math.min(24, Number((n.settings as { limit?: unknown }).limit) || 8);
    // newest is also every section's empty-match fallback, so it is always loaded.
    newest = Math.max(newest, limit);
    if (s.productSource === 'best_seller') bestSellers = Math.max(bestSellers, limit);
    if (s.productSource === 'on_sale') onSale = true;
  }
  return { categories, productIds, newest, bestSellers, onSale };
}
