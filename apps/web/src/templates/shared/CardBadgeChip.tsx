import type { CSSProperties, ReactNode } from 'react';

/** What a chip says: the pack's own markers, or the live offer in the label's slot or beside the price. */
type CardBadgeKind = 'sale' | 'new' | 'promotion' | 'promotion-price';

/**
 * The one badge chip a product card draws: the merchant's own free-text label, the pack's sale/New marker, and the live
 * offer that takes the label's slot when the product has no label of its own.
 *
 * A card hands in one class string and one style object and renders both the label and the offer through this same
 * component, so the two cannot drift apart: there is a single place the chip's look is written, and the offer has no
 * styling of its own to fall behind when the label's look changes.
 */
export function CardBadgeChip({
  children,
  className,
  style,
  badge,
  ariaHidden,
}: {
  children: ReactNode;
  className: string;
  style?: CSSProperties;
  badge?: CardBadgeKind;
  ariaHidden?: boolean;
}) {
  return (
    <span
      data-badge={badge}
      className={className}
      style={style}
      aria-hidden={ariaHidden || undefined}
    >
      {children}
    </span>
  );
}
