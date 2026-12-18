'use client';

import { useCallback, useRef, useState } from 'react';

/**
 * Runs `fn` at most once at a time: a second call while the first is still running does nothing (it returns the
 * first call's promise). `busy` is true from the CLICK, not from when the work reaches the server, so a button
 * disabled by it cannot be pressed twice during a slow first step.
 */
export function useSingleFlight<T>(fn: () => Promise<T>): { run: () => Promise<T>; busy: boolean } {
  const inFlight = useRef<Promise<T> | null>(null);
  const [busy, setBusy] = useState(false);
  const latest = useRef(fn);
  latest.current = fn;
  const run = useCallback((): Promise<T> => {
    if (inFlight.current) return inFlight.current;
    setBusy(true);
    const p = latest.current().finally(() => {
      inFlight.current = null;
      setBusy(false);
    });
    inFlight.current = p;
    return p;
  }, []);
  return { run, busy };
}
