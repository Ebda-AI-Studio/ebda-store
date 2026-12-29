'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import Link from '../StoreLink';
import { useStickyBarHeight } from './useStickyBarHeight';
import { useAnchorOffscreen } from './useAnchorOffscreen';

/**
 * Phone-only total + checkout bar for the cart page. `totalLabel` + `total` are one of the
 * summary's own rows, verbatim (label, value and money format), so the always-visible bar can
 * never quote a second price for the same cart (F1). With `anchorRef` (the summary block) it
 * shows only once the summary's checkout button (`[data-cta="button"]`, else the block) has left
 * the reachable area, like the PDP buy bar (taste re-audit P2-3: the bar sat over a visible total
 * and covered the coupon field). Without it, it shows whenever the cart has items. `disabled` carries the cart's own
 * checkoutBlocked value (minimum order / unavailable lines) and `blockedMessage`
 * its message, so there is no second rule. C-04: while it shows it REPLACES the BottomTabBar
 * (`useStickyBarHeight` marks `<html data-task-bar>`), sitting at the bottom edge with the
 * safe-area inset in its own padding, and its height feeds `scroll-padding-bottom` so the
 * promo field is never focused under it. Reserves body space via `body[data-sticky-cart]`.
 */
/** The bar's own height: a 44px button, 8px above and below, the safe-area inset is counted by the observer. */
const BAR_RESERVE = 60;

export function StickyCartTotal(p: {
  /** The summary row the bar repeats: its "Total" (after discounts; shipping is added at checkout). */
  totalLabel: string;
  total: string;
  itemCount: number;
  itemCountLabel: string;
  href: string;
  label: string;
  disabled?: boolean;
  blockedMessage?: string;
  /** The cart summary block; the bar waits until its checkout button is out of view. */
  anchorRef?: RefObject<HTMLElement | null>;
}) {
  // The anchor is the summary's checkout button when there is one.
  const [cta, setCta] = useState<Element | null>(null);
  // STOP-2 P2: the summary's own Total row (`[data-cart-total]`). While it is reachable on screen
  // the bar would quote the same price a second time, so its price waits until the row has left too.
  // Without such a row (a pack that does not tag one) the CTA rule alone decides.
  const [totalRow, setTotalRow] = useState<Element | null>(null);
  // After EVERY render, on purpose: the cart arrives after the first paint and the summary with it, and the summary swaps its
  // button element when the checkout gets blocked or free. Looked up once, the bar never showed, or stayed up beside the button.
  useEffect(() => {
    const box = p.anchorRef?.current;
    setCta(box?.querySelector('[data-cta="button"]') ?? box ?? null);
    setTotalRow(box?.querySelector('[data-cart-total]') ?? null);
  });
  // The bar stands over the bottom BAR_RESERVE px, so an order button with ANY part above that band is on screen and the
  // bar stays away: never two order buttons together (the bar used to lie over a half-visible real one).
  const offscreen = useAnchorOffscreen(cta, { anyPart: true, reserve: BAR_RESERVE });
  const totalOffscreen = useAnchorOffscreen(totalRow);
  // The summary's button can sit under the tab bar while its total is still in view: the bar then carries the button alone. There
  // is always a checkout button in reach, and never the same price twice.
  // Without IntersectionObserver nothing can tell where the button is: the bar stays (checked after mount, so the
  // server HTML and the first client render agree).
  const [noObserver, setNoObserver] = useState(false);
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') setNoObserver(true);
  }, []);
  const show = p.itemCount > 0 && (!p.anchorRef || offscreen || noObserver);
  const showTotal = !p.anchorRef || totalOffscreen || !totalRow;
  // 'blocked' = the bar also carries the one-line blocked message (~24px taller),
  // so globals.css reserves more body space for it.
  const flag = p.disabled && p.blockedMessage ? 'blocked' : '1';
  useEffect(() => {
    if (!show) return;
    document.body.dataset.stickyCart = flag;
    return () => {
      delete document.body.dataset.stickyCart;
    };
  }, [show, flag]);
  const barRef = useRef<HTMLDivElement>(null);
  useStickyBarHeight(barRef, show);
  if (!show) return null;
  return (
    <div
      ref={barRef}
      data-testid="sticky-cart-total"
      className="sticky-bar-in fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background px-4 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] md:hidden"
      data-consent-stands-down
    >
      {p.disabled && p.blockedMessage && (
        <p className="mb-1.5 text-xs text-muted-foreground">{p.blockedMessage}</p>
      )}
      <div className="flex items-center gap-3">
        {showTotal && (
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs text-muted-foreground">
              {p.totalLabel} · {p.itemCountLabel}
            </p>
            <p
              data-testid="sticky-cart-total-value"
              className="text-sm font-semibold tabular-nums text-foreground"
            >
              {p.total}
            </p>
          </div>
        )}
        {p.disabled ? (
          <button
            type="button"
            disabled
            className={`h-11 rounded-[var(--radius)] bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50 ${showTotal ? '' : 'flex-1'}`}
          >
            {p.label}
          </button>
        ) : (
          <Link
            href={p.href}
            // nowrap + no transition: the button changes width with the price beside it, and a slow change broke its text in two lines
            className={`inline-flex h-11 items-center justify-center whitespace-nowrap rounded-[var(--radius)] bg-primary px-5 text-sm font-semibold text-primary-foreground !transition-none ${showTotal ? '' : 'flex-1'}`}
          >
            {p.label}
          </Link>
        )}
      </div>
    </div>
  );
}
