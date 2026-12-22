/**
 * How many of the lines we asked for are really in the cart. `CartService.addItems` skips a line that breaks a product rule (required
 * personal text missing, a size that is gone, wholesale only) without saying so, so "lines tried" is not "lines added": a caller that
 * tells a shopper what was added counts from the cart it got back. `lines` must be lines the cart did not already hold.
 */
type Line = { productId: string; variantId?: string | null };

export function landedCount(cart: { items: readonly Line[] }, lines: readonly Line[]): number {
  const key = (l: Line) => `${l.productId}:${l.variantId ?? ''}`;
  const inCart = new Set(cart.items.map(key));
  return lines.filter(l => inCart.has(key(l))).length;
}
