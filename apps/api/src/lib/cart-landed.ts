/**
 * Which of the lines we asked for are really in the cart. `CartService.addItems` skips a line that breaks a product rule (required
 * personal text missing, a size that is gone, wholesale only) without saying so, so "lines tried" is not "lines added": a caller that
 * tells a shopper what was added counts from the cart it got back. `lines` must be lines the cart did not already hold.
 */
import { activePersonalisation } from '@ebda/shared';
import logger from './logger';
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

/**
 * The skipped lines whose product requires personal text, by name (one entry per line), so the page can ask for the text instead of
 * saying "gone". It does not check WHY a line was skipped: a line that is also out of stock is named too. The names are extra, and the
 * other lines are already in the cart, so a failed read is logged and answers none.
 */
export async function awaitingText(
  storeId: string,
  skipped: readonly Line[]
): Promise<Array<{ name: string; nameAr: string | null }>> {
  if (skipped.length === 0) return [];
  let products;
  try {
    const db = await storeDb(storeId);
    products = await db.product.findMany({
      where: {
        id: { in: skipped.map(l => l.productId) },
        storeId,
        status: 'active',
        deletedAt: null,
      },
      select: { id: true, name: true, nameAr: true, audience: true, personalisation: true },
    });
  } catch (err) {
    logger.warn({ err, storeId }, '[cart-link] could not read the names of the skipped lines');
    return [];
  }
  return skipped.flatMap(l => {
    const p = products.find(x => x.id === l.productId);
    return p &&
      p.audience !== 'wholesale_only' &&
      activePersonalisation(p.personalisation)?.required
      ? [{ name: p.name, nameAr: p.nameAr ?? null }]
      : [];
  });
}
