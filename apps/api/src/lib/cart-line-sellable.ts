/**
 * Would checkout refuse this cart line whatever the stock? One rule for every surface that shows a line with a price (the cart
 * and the abandoned-cart reminder), matching the engine's refusals (packages/repo/src/do/pricing.ts and checkout.ts):
 * deleted or unpublished product, switched-off size, wholesale-only product for a non-member, and a line with no size on a
 * product that now has sizes.
 */
export interface SellableLine {
  variantId?: string | null;
  variant?: { isActive?: boolean | null } | null;
  product: {
    deletedAt?: Date | string | null;
    status: string;
    audience?: string | null;
    _count?: { variants: number };
  };
}

export function lineCannotBeSold(line: SellableLine, wholesaleMember: boolean): boolean {
  const { product } = line;
  if (product.deletedAt != null || product.status !== 'active') return true;
  if (line.variant?.isActive === false) return true;
  // An audience this code does not know is refused, as the engine does.
  if (product.audience != null && product.audience !== 'public') {
    if (!(product.audience === 'wholesale_only' && wholesaleMember)) return true;
  }
  return !line.variantId && (product._count?.variants ?? 0) > 0;
}
