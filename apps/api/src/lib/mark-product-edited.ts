import { storeWriter } from './repo-factory';

/**
 * Move a product's `updatedAt` for a merchant's edit that writes no column of the product row: its options and their values, a
 * size removed or switched off, its tags, its place in a collection, the text of a picture. Without it the undo of a Shopify
 * import (row 1058) takes the draft for untouched and deletes work the merchant did. Call it BEFORE the edit: a failure after it
 * only keeps a draft.
 */
export async function markProductEdited(
  storeId: string,
  productIds: string | string[]
): Promise<void> {
  const ids = [productIds].flat();
  if (ids.length === 0) return;
  await (
    await storeWriter(storeId)
  ).product.updateMany({ where: { id: { in: ids }, storeId }, data: { updatedAt: new Date() } });
}
