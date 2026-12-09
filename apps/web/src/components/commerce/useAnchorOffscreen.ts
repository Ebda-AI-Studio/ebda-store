'use client';

import { useEffect, useState, type RefObject } from 'react';

/** Pixels the fixed BottomTabBar covers at the bottom of the viewport: `--bottom-tab-h` plus
 *  the safe-area inset. Measured through a throwaway probe because both are CSS values
 *  (`env()` cannot be read from script any other way). 0 when nothing resolves. */
export function measureBottomObstruction(): number {
  const probe = document.createElement('div');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText =
    'position:fixed;left:0;top:0;width:0;visibility:hidden;pointer-events:none;' +
    'height:calc(var(--bottom-tab-h, 0px) + env(safe-area-inset-bottom, 0px))';
  document.body.appendChild(probe);
  const h = probe.getBoundingClientRect().height;
  probe.remove();
  return Number.isFinite(h) ? Math.round(h) : 0;
}

/** Pixels of the open cookie notice, which stands on top of the tab bar (it sends `resize` when it comes and goes). */
const cookieNoticeHeight = () =>
  document.querySelector<HTMLElement>('[data-cookie-banner]')?.offsetHeight ?? 0;

/** Pixels a header that sticks covers at the top; 0 when it scrolls away. */
const headerHeight = () =>
  parseFloat(document.documentElement.style.getPropertyValue('--header-h')) || 0;

/** True while `ref`'s element is NOT reachable on screen, in EITHER direction (below the
 *  fold or scrolled past). "Reachable" means above the fixed bottom tab bar: the observer's
 *  bottom edge is pulled up by the tab bar + safe-area height, so a button hidden under the
 *  bar counts as off-screen and the sticky bar covers for it (B0-49). It starts false and
 *  only flips on the IntersectionObserver callback, whose first call reports the element's
 *  real position, so a product whose button is already reachable never flashes a bar, and
 *  one whose button is below the fold gets the bar from first paint. The observer is rebuilt
 *  on resize/rotation because the obstruction changes with the safe-area inset. Stays false
 *  without IntersectionObserver. */
export function useAnchorOffscreen(
  ref: RefObject<Element | null> | Element | null,
  /**
   * `anyPart`: the anchor counts as on screen as soon as ANY part of it is in the reachable area (default: all of it).
   * `reserve`: pixels at the bottom the bar itself will cover, counted as not reachable besides the tab bar.
   * The cart's order bar uses both: it must never stand over a visible order button of the cart.
   */
  opts: { anyPart?: boolean; reserve?: number } = {}
): boolean {
  const { anyPart = false, reserve = 0 } = opts;
  const [offscreen, setOffscreen] = useState(false);
  useEffect(() => {
    const el = ref && 'current' in ref ? ref.current : ref;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    let io: IntersectionObserver | undefined;
    const observe = () => {
      io?.disconnect();
      io = new IntersectionObserver(([e]) => setOffscreen(!e.isIntersecting), {
        // The whole row must be inside the reachable area: a button half-covered by the tab bar, or
        // under the sticky header (`--header-h`, StickyHeaderOffset), is not reachable, so the bar stays
        // up for it. 0.99, not 1: at a fractional position Chrome reports 0.9999993 for a row that is
        // fully in view, and the bar stayed up beside it.
        threshold: anyPart ? 0 : 0.99,
        rootMargin: `${-headerHeight()}px 0px -${Math.max(measureBottomObstruction(), reserve) + cookieNoticeHeight()}px 0px`,
      });
      io.observe(el);
    };
    observe();
    window.addEventListener('resize', observe);
    return () => {
      window.removeEventListener('resize', observe);
      io?.disconnect();
    };
  }, [ref, anyPart, reserve]);
  return offscreen;
}
