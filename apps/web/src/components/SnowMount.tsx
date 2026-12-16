'use client';

/**
 * Mounts the snow effect (SNOW-EFFECT-1216) when, and only when, `storeSnowGate` says so: the merchant's switch is on, the
 * visitor did not ask for reduced motion, the phone choice allows it, and no segment of the path is a money or personal page.
 * Switch off = this component renders nothing and never touches the layer module (no chunk, no CSS). The layer is loaded after
 * idle so it never competes with the first paint, and it takes no space (a fixed, click-through layer).
 */
import { storeSnowGate } from '@ebda/shared';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ComponentType } from 'react';
import { useStoreTheme } from '../contexts/StoreContext';

type LayerProps = { density: 'low' | 'medium' };
const PHONE_QUERY = '(max-width: 767px)';
const REDUCED_QUERY = '(prefers-reduced-motion: reduce)';

export function SnowMount() {
  const theme = useStoreTheme() as unknown as Record<string, unknown>;
  const pathname = usePathname() ?? '/';
  const enabled = theme.snowEnabled === true;
  const [env, setEnv] = useState<{ reducedMotion: boolean; isPhone: boolean } | null>(null);
  const [Layer, setLayer] = useState<ComponentType<LayerProps> | null>(null);

  // The visitor's motion and screen preference, read (and followed) only while the switch is on.
  useEffect(() => {
    if (!enabled) return;
    const reduced = window.matchMedia(REDUCED_QUERY);
    const phone = window.matchMedia(PHONE_QUERY);
    const read = () => setEnv({ reducedMotion: reduced.matches, isPhone: phone.matches });
    read();
    reduced.addEventListener('change', read);
    phone.addEventListener('change', read);
    return () => {
      reduced.removeEventListener('change', read);
      phone.removeEventListener('change', read);
    };
  }, [enabled]);

  const gate = env
    ? storeSnowGate({ theme, pathname, ...env })
    : { show: false, density: 'low' as const };

  // The layer chunk is requested only once every gate holds, and after the browser is idle.
  useEffect(() => {
    if (!gate.show || Layer) return;
    let cancelled = false;
    const load = () =>
      void import('./SnowLayer').then(m => {
        if (!cancelled) setLayer(() => m.SnowLayer);
      });
    const w = window as unknown as {
      requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(load, { timeout: 3000 });
      return () => {
        cancelled = true;
        w.cancelIdleCallback?.(id);
      };
    }
    const id = window.setTimeout(load, 1500);
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
  }, [gate.show, Layer]);

  if (!gate.show || !Layer) return null;
  return <Layer density={gate.density} />;
}
