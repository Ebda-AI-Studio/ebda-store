/**
 * Which of the lines we asked for are really in the cart. `CartService.addItems` skips a line that breaks a product rule (required
 * personal text missing, a size that is gone, wholesale only) without saying so, so "lines tried" is not "lines added": a caller that
 * tells a shopper what was added counts from the cart it got back. `lines` must be lines the cart did not already hold.
 */
import { activePersonalisation } from '@ebda/shared';
import { storeDb } from './repo-factory';

type Line = { productId: string; variantId?: string | null };

export function skippedLines<T extends Line>(
  cart: { items: readonly Line[] },
  lines: readonly T[]
): T[] {
  const key = (l: Line) => `${l.productId}:${l.variantId ?? ''}`;
  const inCart = new Set(cart.items.map(key));
  return lines.filter(l => !inCart.has(key(l)));
}

/** The skipped lines' products that only wait for the shopper's personal text, by name, so the page can say that instead of "gone". */
export async function awaitingText(
  storeId: string,
  skipped: readonly Line[]
): Promise<Array<{ name: string; nameAr: string | null }>> {
  if (skipped.length === 0) return [];
  const db = await storeDb(storeId);
  const products = await db.product.findMany({
    where: {
      id: { in: skipped.map(l => l.productId) },
      storeId,
      status: 'active',
      deletedAt: null,
    },
    select: { id: true, name: true, nameAr: true, audience: true, personalisation: true },
  });
  return skipped.flatMap(l => {
    const p = products.find(x => x.id === l.productId);
    return p &&
      p.audience !== 'wholesale_only' &&
      activePersonalisation(p.personalisation)?.required
      ? [{ name: p.name, nameAr: p.nameAr ?? null }]
      : [];
  });
}
