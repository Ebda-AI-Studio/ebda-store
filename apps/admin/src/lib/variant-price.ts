/**
 * `ProductVariant.price` is `Int?` — an OVERRIDE, where null means "sell at the
 * product's price". The variants endpoint returns the raw row, so admin code
 * that reads it as a plain number prices an inheriting variant at 0 (#1919).
 * Every storefront/API consumer applies `variant.price ?? product.price`; these
 * helpers are the admin's copy of that rule.
 */

/** The price a variant actually sells at, in piastres. */
export function effectiveVariantPrice(variantPrice: number | null, productPrice: number): number {
  return variantPrice ?? productPrice;
}
