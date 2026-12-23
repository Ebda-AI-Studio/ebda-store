/**
 * What only the AI wrote on a product (register row 1058). The AI fills empty fields and picks a category by itself, minutes after
 * a product is made; that is not an edit by the merchant.
 */

/**
 * How long after its createdAt a product may still be written by its own making: the create, then the variants write (one Durable
 * Object call) right after it. Later than this it is an edit, unless `aiOnlyUpdatedAt` says that only the AI wrote it.
 */
export const PRODUCT_MAKING_MS = 10_000;

/** `ProductCategory.source` of a category the AI picked. Every other link has NULL. */
export const AI_CATEGORY_LINK = 'ai';

/** Whether nobody but its own making and the AI has written this product row. */
export function onlyMadeOrAiWritten(p: {
  createdAt: Date | string;
  updatedAt: Date | string;
  aiOnlyUpdatedAt?: Date | string | null;
}): boolean {
  const at = (d: Date | string) => new Date(d).getTime();
  return (
    at(p.updatedAt) <= at(p.createdAt) + PRODUCT_MAKING_MS ||
    (!!p.aiOnlyUpdatedAt && at(p.aiOnlyUpdatedAt) === at(p.updatedAt))
  );
}
