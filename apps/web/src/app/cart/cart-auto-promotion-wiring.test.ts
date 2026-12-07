/**
 * Cart page shows the automatic promotion like checkout (register: "Cart page shows no promotion line"). CartClient
 * needs the full provider tree, so the wiring is pinned on source (same approach as cart-unavailable-wiring.test.ts);
 * the figure is the SERVER's (preview endpoint), never recomputed in the client, and feeds the same discount the
 * summary total uses. Coupon-vs-promotion choice is the shared `primaryDiscount` (tested in AutoPromotionLine.test.tsx).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const cart = readFileSync(join(__dirname, 'CartClient.tsx'), 'utf8');

describe('cart page automatic promotion wiring', () => {
  it('asks the server preview (browse bucket) for the loose cart lines', () => {
    expect(cart).toMatch(/useAutoPromotionPreview\(\s*store\.id,\s*cartItems\.map/);
    expect(cart).toMatch(/\{\},\s*true\s*\)/);
  });
  it('uses the server discount in the total, through primaryDiscount', () => {
    expect(cart).toContain('autoPromotion?.discount ?? 0');
    expect(cart).toContain('primaryDiscount(couponDiscount, autoDiscount)');
    expect(cart).toMatch(/computeOrderAmounts\(\{\s*subtotal,\s*discount,/);
  });
  it('shows the line (labelled) in both the themed summary and the default summary, only when discount > 0', () => {
    expect(cart).toContain('discountLabel={');
    expect(cart).toContain('(promoApplied || autoWins) && discount > 0');
    expect(cart).toContain("t('Automatic offer', 'عرض تلقائي')");
  });
});
