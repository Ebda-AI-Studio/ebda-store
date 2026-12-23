import type { Prisma } from '@ebda/database';

/**
 * Product relations the Shopify importer writes itself, or the system fills by itself (computed rows that go with the draft).
 * Everything else on the Product model is the merchant's work or an order's, and ANY row there keeps the draft (clean-up of a dead
 * step, and undo of an import). The two lists together must name every relation of the Product model in schema.prisma
 * (tests/unit/shopify-import-relations.test.ts fails when one is added and not considered), so a new table related to products is
 * never silently left out.
 */
// pq-allow(unused-export): imported by tests/unit/shopify-import-relations.test.ts
export const IMPORTER_OR_SYSTEM_RELATIONS = [
  'store',
  'sizeChart',
  'images',
  'tags',
  'variants',
  'inventoryHistory',
  'embedding',
  'embedFailure',
  'dailyViews',
  'aiRecsAsSource',
  'aiRecsAsTarget',
] as const;
// pq-allow(unused-export): imported by tests/unit/shopify-import-relations.test.ts
export const MERCHANT_RELATIONS = [
  'categories',
  'cartItems',
  'orderItems',
  'wishlists',
  'reviews',
  'returnItems',
  'options',
  'relationsAsSource',
  'relationsAsTarget',
  'faqs',
  'purchaseOrderItems',
  'stockAdjustmentItems',
  'reorderRules',
  'backorderLines',
  'warehouseStock',
  'countLines',
  'bundleItems',
  'model3d',
  'priceTiers',
  'catalogImportItems',
  // written by merchant-facing services too (suggestion actions, manual pairings): any row keeps the draft
  'reorderSuggestions',
  'deadstockFlags',
  'fbtAsProduct1',
  'fbtAsProduct2',
] as const;
/** The merchant relations that are one row, not a list (filtered with `is: null`, not `none`). */
// pq-allow(unused-export): imported by tests/unit/shopify-import-relations.test.ts
export const TO_ONE_RELATIONS: readonly string[] = ['model3d'];

/** The filter "no row in any merchant relation", for the condition of a write. */
export function noMerchantRows(): Prisma.ProductWhereInput {
  const where: Record<string, unknown> = {};
  for (const k of MERCHANT_RELATIONS)
    where[k] = TO_ONE_RELATIONS.includes(k) ? { is: null } : { none: {} };
  return where as Prisma.ProductWhereInput;
}
