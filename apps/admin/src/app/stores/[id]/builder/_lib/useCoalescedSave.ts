'use client';

import { useCallback, useEffect, useRef } from 'react';

/**
 * Turns "save the draft now" into "save the draft once things went quiet": every call returns a promise, and calls that
 * arrive within `quietMs` of each other share ONE `save()` and its answer (the last document wins, because `save` reads the
 * latest document when it runs). Used for one-click theme choices: each is its own Undo step in the document at once, but
 * trying five presets in a row is one draft write, not five against the API's 30-a-minute write limit.
 */
export function useCoalescedSave(
  save: () => Promise<boolean>,
  quietMs: number
): () => Promise<boolean> {
  const latest = useRef(save);
  latest.current = save;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const waiting = useRef<Array<(ok: boolean) => void>>([]);

  useEffect(
    () => () => {
      // Leaving the panel: the document is dirty, so the builder's own autosave writes it; do not leave callers hanging.
      if (timer.current) clearTimeout(timer.current);
      for (const done of waiting.current.splice(0)) done(false);
    },
    []
  );

  return useCallback(() => {
    return new Promise<boolean>(resolve => {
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
    });
  }, [quietMs]);
}
