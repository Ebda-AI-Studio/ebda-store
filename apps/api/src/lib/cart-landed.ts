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

type Named = { name: string; nameAr: string | null };

/**
 * What the page may say about the lines the shopper did not get (one entry per line), for products the shop still shows: a deleted,
 * hidden or wholesale-only product is counted but never named. `personalise` are those that require personal text, so the page can
 * ask for it instead of saying "gone"; it does not check WHY a line was skipped. The names are extra, and the other lines are already
 * in the cart, so a failed read is logged and answers none.
 */
export async function describeMissed(
  storeId: string,
  missed: readonly Line[]
): Promise<{ personalise?: Named[]; unavailableNames?: Named[] }> {
  if (missed.length === 0) return {};
  let products;
  try {
    const db = await storeDb(storeId);
    products = await db.product.findMany({
      where: {
        id: { in: missed.map(l => l.productId) },
        storeId,
        status: 'active',
        deletedAt: null,
      },
      select: { id: true, name: true, nameAr: true, audience: true, personalisation: true },
    });
  } catch (err) {
    logger.warn({ err, storeId }, '[cart-link] could not read the names of the skipped lines');
    return {};
  }
  const shown = missed.flatMap(l => {
    const p = products.find(x => x.id === l.productId);
    return p && p.audience !== 'wholesale_only' ? [p] : [];
  });
  const named = (p: (typeof shown)[number]) => ({ name: p.name, nameAr: p.nameAr ?? null });
  const personalise = shown
    .filter(p => activePersonalisation(p.personalisation)?.required)
    .map(named);
  return {
    ...(personalise.length > 0 ? { personalise } : {}),
    ...(shown.length > 0 ? { unavailableNames: shown.map(named) } : {}),
  };
}
