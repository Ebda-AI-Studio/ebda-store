/**
 * A box checkout refuses (BUNDLE_NOT_PURCHASABLE) must stop the checkout buttons with the same words as a refused product.
 * Source pins, as in cart-unavailable-wiring.test.ts: CartClient and CheckoutClient need the full provider tree.
 * Dahab's bag drawer is not covered: it does not change in this pull request.
 * The values are proven in cart-lines.test.ts and BundleLine.render.test.tsx.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(__dirname, p), 'utf8');

describe('a refused box blocks checkout', () => {
  it('keeps the server flag on the box', () => {
    expect(read('../../contexts/CartContext.tsx')).toMatch(
      /unavailable: bundle\.unavailable === true \? true : undefined,/
    );
  });

  it('/cart counts boxes among the unavailable items and marks the box line', () => {
    const cart = read('CartClient.tsx');
    expect(cart).toContain('[...cartItems, ...cartBundles].filter(i => i.unavailable)');
    expect(cart).toContain('unavailable={bundle.unavailable}');
  });

  it('checkout names the box and leaves it out of the summary it totals', () => {
    const checkout = read('../checkout/CheckoutClient.tsx');
    expect(checkout).toContain('cartContextBundles.filter(b => b.unavailable)');
    expect(checkout).toMatch(/cartContextBundles\s*\.filter\(b => !b\.unavailable\)/);
  });
});

describe('a line or box short of stock blocks checkout too, in its own words', () => {
  it('every checkout button asks hasShortStock', () => {
    expect(read('CartClient.tsx')).toContain('hasShortStock(cartItems, cartBundles)');
    expect(read('../checkout/CheckoutClient.tsx')).toContain(
      'hasShortStock(cartContextItems, cartContextBundles)'
    );
  });

  it('every list of cart lines shows the note', () => {
    for (const file of [
      'CartClient.tsx',
      '../../templates/base/CartTable.tsx',
      '../../templates/dahab/CartTable.tsx',
    ]) {
      expect(read(file), file).toContain('<CartLineStockNotice left={item.stockLeft} />');
    }
    expect(read('CartClient.tsx')).toContain('stockLeft: item.stockLeft,');
  });
});
