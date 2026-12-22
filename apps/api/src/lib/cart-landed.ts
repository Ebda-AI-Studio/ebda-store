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
 * hidden or wholesale-only product is counted but never named. `skipped` are lines the cart refused; `unsold` are ids that cannot be
 * bought at all (a size that is switched off, or a product's own id). `personalise` are the SKIPPED products that require personal
 * text, so the page can ask for it instead of saying "gone"; it does not check WHY a line was skipped. The names are extra, and the
 * other lines are already in the cart, so a failed read is logged and answers none.
 */
export async function describeMissed(
  storeId: string,
  skipped: readonly Line[],
  unsold: readonly string[] = []
): Promise<{ personalise?: Named[]; unavailableNames?: Named[] }> {
  if (skipped.length === 0 && unsold.length === 0) return {};
  let missed: string[];
  let products;
  try {
    const db = await storeDb(storeId);
    // a size that is switched off still names its product
    const off = unsold.length
      ? await db.productVariant.findMany({
          where: { id: { in: [...unsold] }, product: { storeId } },
          select: { id: true, productId: true },
        })
      : [];
    const offProduct = new Map(off.map(v => [v.id, v.productId]));
    missed = [...unsold.map(id => offProduct.get(id) ?? id), ...skipped.map(l => l.productId)];
    products = await db.product.findMany({
      where: {
        id: { in: missed },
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
  const shownOf = (ids: readonly string[]) =>
    ids.flatMap(id => {
      const p = products.find(x => x.id === id);
      return p && p.audience !== 'wholesale_only' ? [p] : [];
    });
  const shown = shownOf(missed);
  const named = (p: (typeof shown)[number]) => ({ name: p.name, nameAr: p.nameAr ?? null });
  const personalise = shownOf(skipped.map(l => l.productId))
    .filter(p => activePersonalisation(p.personalisation)?.required)
    .map(named);
  return {
    ...(personalise.length > 0 ? { personalise } : {}),
    ...(shown.length > 0 ? { unavailableNames: shown.map(named) } : {}),
  };
}
