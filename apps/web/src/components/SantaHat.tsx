'use client';

/**
 * Santa hat on the logo (SANTA-HAT-1229). A decoration and nothing else: it wraps the logo the header already renders, and
 * hangs a hat on the logo's top corner when the merchant switched it on for this page (`storeSantaHatGate`).
 *
 * What it may never do, and how that is held:
 *  - take a tap: the hat is `pointer-events: none` and `aria-hidden`, so the logo link underneath still opens the shop;
 *  - cover a letter: the hat sits on the logo's top edge, tilted to the right, and its lowest point - the corner of the
 *    cuff that the tilt drops lowest - sits on the ascender line of a wordmark, not on the x-height. A name ending in a
 *    capital or an ascender (b, d, t, l, k) keeps its tallest pixels (Ahmad, after the reviewer measured the first cut
 *    inside the ascender line);
 *  - show where it does not fit: the box is measured, and a logo under `SANTA_HAT_MIN_LOGO_PX` gets no hat at all;
 *  - flip in Arabic: every offset is physical (`left`), never logical, so the hat sits the same way round in both
 *    directions;
 *  - depend on the snow switch: `santaHatEnabled` is its own key. Either effect runs alone.
 *
 * Sizes are all percentages of the logo box, so the hat scales with whatever the merchant's logo size is, and it holds its
 * own shape for any logo aspect ratio (the SVG has a fixed viewBox and `overflow: visible`).
 */
import { santaHatFits, storeSantaHatGate } from '@ebda/shared';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useStoreTheme } from '../contexts/StoreContext';

/** Where the hat sits on the logo box, as percentages of that box (a 72 x 62 hat). */
const HAT = {
  left: '88.4%',
  top: '-4.25%',
  height: '33%',
  aspectRatio: '72 / 62',
  rotate: '18deg',
} as const;

/** The hat: a red cone with a shaded back edge, a white cuff and a white bobble. Two greys keep it visible on a white header. */
function HatSvg() {
  return (
    <svg
      viewBox="0 0 72 62"
      className="block h-full w-full overflow-visible"
      style={{ filter: 'drop-shadow(0 1px 2px rgb(0 0 0 / 0.18))' }}
      focusable="false"
    >
      <path d="M12 50 C 13 30, 27 12, 47 7 C 45 24, 42 38, 40 50 Z" fill="#cc2229" />
      <path d="M47 7 C 45 24, 42 38, 40 50 L 34 50 C 36 38, 39 24, 41 8 Z" fill="#a81b21" />
      <rect
        x="6"
        y="44"
        width="42"
        height="16"
        rx="8"
        fill="#ffffff"
        stroke="#e6e6e6"
        strokeWidth="1.5"
      />
      <circle cx="51" cy="9" r="8" fill="#ffffff" stroke="#e6e6e6" strokeWidth="1.5" />
    </svg>
  );
}

export function SantaHat({ children }: { children: ReactNode }) {
  const theme = useStoreTheme() as unknown as Record<string, unknown>;
  const pathname = usePathname() ?? '/';
  const on = storeSantaHatGate({ theme, pathname });
  const box = useRef<HTMLSpanElement>(null);
  // Optimistic until measured: the logo is already large enough on every stock header, so the hat does not pop in late.
  const [fits, setFits] = useState(true);

  useEffect(() => {
    if (!on) return;
    const el = box.current;
    if (!el) return;
    const measure = () => setFits(santaHatFits(el.getBoundingClientRect().height));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [on]);

  if (!on) return <>{children}</>;

  return (
    <span ref={box} className="relative inline-flex max-w-full items-center justify-center">
      {children}
      {fits && (
        <span
          aria-hidden="true"
          data-testid="santa-hat"
          className="pointer-events-none absolute select-none"
          style={{
            left: HAT.left,
            top: HAT.top,
            height: HAT.height,
            aspectRatio: HAT.aspectRatio,
            transform: `rotate(${HAT.rotate})`,
          }}
        >
          <HatSvg />
        </span>
      )}
    </span>
  );
}
