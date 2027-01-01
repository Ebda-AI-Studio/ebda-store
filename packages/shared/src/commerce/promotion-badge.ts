/**
 * Where a live promotion appears on a product card, and what the merchant's own label does about it.
 *
 * The merchant's per-product label (`Product.badgeLabel` / `badgeLabelAr`) is FREE TEXT - STUNNING, BESTSELLER,
 * BUY ONE GET ONE - and it is drawn exactly as it always was. A promotion must never damage that path, and it must know
 * the label exists. So one rule decides, in one place, and every card renders from its answer:
 *
 *   no label                     → the offer fills the label's slot (the band)
 *   a label that IS this offer   → one band, nothing else (a normalised compare, so a hand-typed copy still matches)
 *   a label that is something else → the label keeps the band, the offer sits beside the price
 *
 * A store setting is the master switch: `off` (the default, so nothing changes on any live storefront), `auto` (the rule
 * above), and `force-price` for testing the beside-the-price placement on a product with no label.
 *
 * There is deliberately no `force-band`: once the label always wins the slot, "force the band" behaves exactly like
 * `auto` (auto bands the offer precisely when there is no label), so it would be a second name for the same rule.
 */
export type PromotionBadgeSetting = 'off' | 'auto' | 'force-price';

/** What the card should draw: nothing, the label's slot, or the chip beside the price. */
// pq-allow(unused-export): the rule's public shape; the cards and the admin control read it.
export type PromotionBadgePlacement = 'none' | 'band' | 'price-line';

/** The value an unset store carries. Off, so a store that never touched the setting renders as it did before. */
const PROMOTION_BADGE_DEFAULT: PromotionBadgeSetting = 'off';

/**
 * Compare two pieces of merchant/offer text the way a person would: trimmed, inner whitespace collapsed, case folded.
 * NFKC first so an Arabic or full-width form typed in a different keyboard does not read as a different word.
 */
// pq-allow(unused-export): imported by tests/unit/promotion-badge-placement.test.ts, which pins the compare.
export function normalizeBadgeText(text: string | null | undefined): string {
  return (
    (text ?? '')
      .normalize('NFKC')
      .toLocaleLowerCase()
      // Punctuation is not part of what the words say: "Buy one, get one free" typed without the comma is the same
      // offer, and an Arabic label with a comma is not a different label.
      .replace(/[.,!?;:'"()\-\u2013\u2014\u2026\u060c\u061b\u061f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

// pq-allow(unused-export): the rule's public shape; the cards and the admin control read it.
export interface PromotionBadgeInput {
  /** The store's setting; absent means off. */
  setting?: PromotionBadgeSetting | string | null;
  /** The merchant's own label for this product, already in the storefront's language. */
  label?: string | null;
  /** The offer's name in this language, and the generic wording it falls back to, so either can be what the label says. */
  offerName?: string | null;
  offerFallback?: string | null;
}

/** True when the merchant's label already says this offer (so a second badge would be the same sentence twice). */
// pq-allow(unused-export): imported by tests/unit/promotion-badge-placement.test.ts, which pins the compare.
export function labelNamesOffer(
  label: string | null | undefined,
  offerName: string | null | undefined,
  offerFallback?: string | null
): boolean {
  const text = normalizeBadgeText(label);
  if (!text) return false;
  return (
    text === normalizeBadgeText(offerName) ||
    (!!normalizeBadgeText(offerFallback) && text === normalizeBadgeText(offerFallback))
  );
}

/**
 * The placement for one card. Pure: the caller supplies the label, the offer's words and the store's setting, so the
 * admin preview and the storefront can never disagree about what a given product will look like.
 */
export function resolvePromotionBadgePlacement(
  input: PromotionBadgeInput
): PromotionBadgePlacement {
  const setting = (input.setting ?? PROMOTION_BADGE_DEFAULT) as PromotionBadgeSetting;
  if (setting === 'off') return 'none';
  const hasLabel = normalizeBadgeText(input.label).length > 0;
  if (setting === 'force-price') return 'price-line';
  // auto
  if (!hasLabel) return 'band';
  // A label that already says the offer keeps the slot alone. An uncertain match falls through to the chip: a duplicate
  // chip is less wrong than a card that silently drops a live offer.
  return labelNamesOffer(input.label, input.offerName, input.offerFallback) ? 'none' : 'price-line';
}
