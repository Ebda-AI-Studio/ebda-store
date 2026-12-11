'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { NileNight } from './NileNight';

/**
 * From 1024px the night panel sits BESIDE the form, 50 / 50 (UIUX B1.1; it was 768 before the shell). Below it the form column is alone:
 * NileNight is not mounted at all (no canvas, no animation loop), not just hidden.
 */
export const NILE_PANEL_MIN_WIDTH = 1024;
const QUERY = `(min-width: ${NILE_PANEL_MIN_WIDTH}px)`;

function useWideEnoughForNile(): boolean {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(QUERY);
    setWide(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setWide(e.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);
  return wide;
}

/** The night panel: the particle field behind, then `children` (three lines, vertically centred, start-aligned, max 360). */
export function NileSidePanel({ children }: { children: ReactNode }) {
  const wide = useWideEnoughForNile();
  return (
    <div data-testid="nile-side-panel" className="relative hidden w-0 flex-1 lg:block">
      <div className="absolute inset-0 bg-[var(--ebda-night)]">
        {wide && <NileNight />}
        <div
          className="absolute inset-0 bg-[color-mix(in_srgb,var(--ebda-night)_55%,transparent)]"
          aria-hidden="true"
        />
        <div className="relative flex h-full items-center px-12 text-[var(--ebda-cream)]">
          <div className="w-full max-w-[360px] text-start">{children}</div>
        </div>
      </div>
    </div>
  );
}
