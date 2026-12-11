'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createSessionWatch,
  SESSION_WATCH_IDLE,
  type SessionWatch,
  type SessionWatchAnswer,
  type SessionWatchState,
} from './session-watch';

/** Runs the session watch while `active`; `attempt` is one session check whose answer the caller has already applied. */
export function useSessionWatch(
  active: boolean,
  attempt: () => Promise<SessionWatchAnswer>
): SessionWatchState & { tryNow: () => void } {
  const [state, setState] = useState<SessionWatchState>(SESSION_WATCH_IDLE);
  const attemptRef = useRef(attempt);
  useEffect(() => {
    attemptRef.current = attempt;
  }, [attempt]);
  const watchRef = useRef<SessionWatch | null>(null);

  useEffect(() => {
    if (!active) return;
    const watch = createSessionWatch({
      attempt: () => attemptRef.current(),
      onState: setState,
    });
    watchRef.current = watch;
    watch.start();
    return () => {
      watch.stop();
      watchRef.current = null;
    };
  }, [active]);

  const tryNow = useCallback(() => watchRef.current?.tryNow(), []);
  return { ...state, tryNow };
}
