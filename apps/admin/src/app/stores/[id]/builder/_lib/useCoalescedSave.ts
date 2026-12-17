'use client';

import { useCallback, useEffect, useMemo, useRef } from 'react';

/**
 * Turns "save the draft now" into "save the draft once things went quiet": every `save()` returns a promise, and calls that
 * arrive within `quietMs` of each other share ONE `run()` and its answer (the last document wins, because `run` reads the
 * latest document when it runs). Used for one-click theme choices: each is its own Undo step in the document at once, but
 * trying five presets in a row is one draft write, not five against the API's 30-a-minute write limit.
 *
 * Nothing waiting is ever dropped: `flush()` runs the waiting write NOW (publish, switching page), and leaving the panel
 * flushes too. The document itself already holds every choice, so the builder's unsaved-changes guard covers the wait.
 */
export function useCoalescedSave(
  run: () => Promise<boolean>,
  quietMs: number
): { save: () => Promise<boolean>; flush: () => Promise<boolean> } {
  const latest = useRef(run);
  latest.current = run;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const waiting = useRef<Array<(ok: boolean) => void>>([]);

  const flush = useCallback((): Promise<boolean> => {
    if (timer.current === null) return Promise.resolve(true); // nothing waiting
    clearTimeout(timer.current);
    timer.current = null;
    const callers = waiting.current.splice(0);
    return latest.current().then(
      ok => {
        callers.forEach(done => done(ok));
        return ok;
      },
      () => {
        callers.forEach(done => done(false));
        return false;
      }
    );
  }, []);

  useEffect(
    () => () => {
      // Leaving the panel: the waiting write goes out now instead of being dropped.
      void flush();
    },
    [flush]
  );

  const save = useCallback(
    () =>
      new Promise<boolean>(resolve => {
        waiting.current.push(resolve);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          timer.current = null;
          const callers = waiting.current.splice(0);
          void latest.current().then(
            ok => callers.forEach(done => done(ok)),
            () => callers.forEach(done => done(false))
          );
        }, quietMs);
      }),
    [quietMs]
  );

  return useMemo(() => ({ save, flush }), [save, flush]);
}

/**
 * Publish, after the choice still waiting for its write has gone out. ONE function for the editor's Publish and for the
 * test that proves it, so removing the flush from the one fails the other.
 */
export async function flushThenPublish<T>(
  theme: { flush: () => Promise<boolean> },
  publish: () => Promise<T>
): Promise<T> {
  await theme.flush();
  return publish();
}
