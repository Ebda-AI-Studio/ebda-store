/**
 * Santa hat on the store logo (SANTA-HAT-1229, Ahmad): the seasonal hat a merchant switches on for a storefront, worn on the
 * corner of the logo in the header. Framework-free and pure, so every template decides the same way.
 *
 * It is NOT the snow effect and does not depend on it: the merchant's `santaHatEnabled` key is its own switch, off by default,
 * and either effect can be on alone. The one thing it shares with snow is the page rule, and it shares it deliberately by
 * reusing the same normalised path check: a hat never shows on cart, checkout, account, orders or any other money or personal
 * page, and it is not fooled by a path prefix, a locale, a query, a percent-encoded segment or a dot segment.
 */

import { isSnowExcludedPath } from './snow';

/**
 * The smallest logo box that can carry a hat without hiding the mark (px of rendered height). Below this the hat would be
 * bigger than the logo's own lettering, so it is left off: the header logo on a phone (56 px) and on a desktop (80 px) both
 * clear it with room to spare, and a merchant who has shrunk their logo to a compact size simply gets no hat.
 */
export const SANTA_HAT_MIN_LOGO_PX = 40;

// pq-allow(unused-export): the shape of the exported `storeSantaHatGate` (declaration emit needs it exported)
export interface StoreSantaHatInput {
  /** The store theme (`useStoreTheme()`); anything missing or of the wrong type is "off". */
  theme: Record<string, unknown> | null | undefined;
  /** The current path (`usePathname()`). */
  pathname: string;
}

/** Whether the hat may render on this page at all: the merchant's own switch, then the money and personal pages. */
export function storeSantaHatGate(input: StoreSantaHatInput): boolean {
  const t = input.theme ?? {};
  if (t.santaHatEnabled !== true) return false;
  return !isSnowExcludedPath(input.pathname);
}

/** Whether a logo box of this height is large enough to wear the hat. */
export function santaHatFits(logoHeightPx: number): boolean {
  return Number.isFinite(logoHeightPx) && logoHeightPx >= SANTA_HAT_MIN_LOGO_PX;
}
