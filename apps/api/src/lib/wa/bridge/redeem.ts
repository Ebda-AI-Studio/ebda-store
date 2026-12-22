/**
 * Redeem a `/cart/from-wa?t=` checkout link (Ruling WA-RPC-3, closes WA-RPC-F1): copy the token's lines into THIS visitor's session
 * cart. The signed, 30-minute, store-bound token is the only capability and carries ids and quantities, never a price: the cart
 * re-prices every line from the Store's own rows. Idempotent (a line already in the cart is not added again), so a refresh or a
 * double mount never doubles a quantity. The buyer key stays inside the token; nothing about the buyer is returned.
 */
import { describeMissed, skippedLines } from '../../cart-landed';
import { storeDb } from '../../repo-factory';
import { CartService } from '../../../services/cart.service';
import { verifyCheckoutToken } from './checkout-token';

export type RedeemResult =
  | {
      redeemed: true;
      added: number;
      unavailable: number;
      personalise?: Array<{ name: string; nameAr: string | null }>;
      unavailableNames?: Array<{ name: string; nameAr: string | null }>;
    }
  | { redeemed: false; reason: 'invalid' };

export async function redeemWaCheckout(
  storeId: string,
  token: unknown,
  sessionId: string,
  customerId?: string
): Promise<RedeemResult> {
  const p = verifyCheckoutToken(token);
  if (!p || p.storeId !== storeId) return { redeemed: false, reason: 'invalid' };
  const db = await storeDb(storeId);
  const ids = p.items.map(i => i.variantId);
  const [variants, simple] = await Promise.all([
    db.productVariant.findMany({
      where: { id: { in: ids }, isActive: true, product: { storeId, deletedAt: null } },
      select: { id: true, productId: true },
    }),
    db.product.findMany({
      where: { storeId, id: { in: ids }, deletedAt: null, status: 'active' },
      select: { id: true },
    }),
  ]);
  const vProduct = new Map(variants.map(v => [v.id, v.productId]));
  const simpleIds = new Set(simple.map(s => s.id));
  const lines: Array<{ productId: string; variantId?: string; quantity: number }> = [];
  const unsold: string[] = [];
  for (const it of p.items) {
    const productId = vProduct.get(it.variantId);
    if (productId) lines.push({ productId, variantId: it.variantId, quantity: it.quantity });
    else if (simpleIds.has(it.variantId))
      lines.push({ productId: it.variantId, quantity: it.quantity });
    else unsold.push(it.variantId);
  }
  const mine = await db.cart.findFirst({ where: { storeId, sessionId }, select: { id: true } });
  const have = new Set(
    mine
      ? (
          await db.cartItem.findMany({
            where: { cartId: mine.id },
            select: { productId: true, variantId: true },
          })
        ).map(i => `${i.productId}:${i.variantId ?? ''}`)
      : []
  );
  const missing = lines.filter(l => !have.has(`${l.productId}:${l.variantId ?? ''}`));
  let skipped: typeof missing = [];
  if (missing.length > 0) {
    const cart = await CartService.addItems(storeId, sessionId, missing, customerId);
    skipped = skippedLines(cart, missing);
  }
  // a line the cart skipped (required personal text, for one) is told to the shopper like any other they did not get
  // a size that is switched off still names its product; an id that is a product's own is looked up as it is
  const off = unsold.length
    ? await db.productVariant.findMany({
        where: { id: { in: unsold }, product: { storeId } },
        select: { id: true, productId: true },
      })
    : [];
  const offProduct = new Map(off.map(v => [v.id, v.productId]));
  const described = await describeMissed(storeId, [
    ...unsold.map(id => ({ productId: offProduct.get(id) ?? id })),
    ...skipped,
  ]);
  return {
    redeemed: true,
    added: missing.length - skipped.length,
    unavailable: unsold.length + skipped.length,
    ...described,
  };
}
