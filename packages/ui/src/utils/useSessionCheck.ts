'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { SessionWatchAnswer } from './session-watch';
import { useSessionWatch } from './useSessionWatch';

/** The answer of one check in api.ts (admin and orders share the shape). */
type SessionCheckAnswer =
  | { status: 'authenticated'; user: unknown }
  | { status: 'signed-out' | 'throttled' | 'unavailable' | 'superseded' };

type Check = (options: { isCurrent: () => boolean }) => Promise<SessionCheckAnswer>;

/** A failing request is a reason to check the session at most this often. */
const SESSION_DOUBT_GAP_MS = 30_000;

/** A page that waits this long for the first answer says why, instead of turning a spinner until the time limit. */
const SESSION_SLOW_MS = 8_000;

/** What the person sees while the answer is unknown. */
export interface ConnectionLineState {
  visible: boolean;
  trying: boolean;
  tryNow: () => void;
}

/**
 * Who is signed in, as far as the server has CONFIRMED it on this page.
 *
 *  - a clear "signed in" sets `user`, a clear refusal removes it (the app then goes to /login);
 *  - no clear answer changes neither: a person confirmed on this page keeps the page and the typed text, anybody else is shown
 *    nothing (`isWaiting`), and the watch asks again until the answer is clear.
 */
export function useSessionCheck<U extends { id: string; role: string }>(config: {
  /** One check with at most one renewal. Must be stable. */
  checkOnce: Check;
  /** The page needs no session (/login, sign-up). */
  isPublic: boolean;
  /** This browser had a session: only then is it worth asking again on a public page. Must be stable. */
  hasEvidence: () => boolean;
  /** Registers who is told about requests and renewals without an answer. Must be stable. */
  onDoubt: (listener: (() => void) | null) => void;
}) {
  const { checkOnce: once, isPublic, hasEvidence, onDoubt } = config;
  const [user, setUserState] = useState<U | null>(null);
  const [answer, setAnswerState] = useState<'none' | 'unknown' | 'clear'>('none');
  const [isSlow, setIsSlow] = useState(false);
  const [hadSession, setHadSession] = useState(false);
  // The same values for callbacks that outlive a render.
  const userRef = useRef<U | null>(null);
  const answerRef = useRef(answer);
  const latestCheck = useRef(0);
  const lastDoubt = useRef(-Infinity);
  /** True after the session of somebody at work on this page was ended, as opposed to a visitor without one. */
  const endedRef = useRef(false);
  const alive = useRef(true);

  const setUser = useCallback((next: U | null) => {
    userRef.current = next;
    setUserState(next);
  }, []);
  const setAnswer = useCallback((next: 'unknown' | 'clear') => {
    answerRef.current = next;
    setAnswerState(next);
  }, []);

  /** Run one check and apply its answer. Only the newest check may touch state. */
  const runCheck = useCallback(
    async (check: Check): Promise<SessionWatchAnswer> => {
      const id = ++latestCheck.current;
      // A check can outlive the component (a slow answer, a pause): its answer is dropped then.
      const isCurrent = () => alive.current && latestCheck.current === id;
      let result: SessionCheckAnswer;
      try {
        result = await check({ isCurrent });
      } catch {
        result = { status: 'unavailable' };
      }
      if (!isCurrent()) return 'unknown';
      const known = userRef.current;
      switch (result.status) {
        case 'authenticated': {
          const next = result.user as U;
          if (known && known.id !== next.id) {
            // The shared cookie belongs to somebody else now: never show one person and act as another.
            endedRef.current = true;
            setUser(null);
          } else if (JSON.stringify(known) !== JSON.stringify(next)) {
            // Changed rights or a changed name arrive at once. An equal answer keeps the same object, so an open page does not
            // load again under the typed text.
            setUser(next);
          }
          break;
        }
        case 'signed-out':
          endedRef.current = known !== null;
          setUser(null);
          break;
        case 'superseded':
          break; // a login or a logout happened meanwhile and sets the state itself (#2161)
        default:
          setAnswer('unknown');
          return result.status === 'throttled' ? 'throttled' : 'unknown';
      }
      setAnswer('clear');
      return 'clear';
    },
    [setAnswer, setUser]
  );

  const checkOnce = useCallback(() => runCheck(once), [runCheck, once]);

  /** A sign-in was accepted or a sign-out began: from here on no earlier check may decide who is signed in. */
  const leaveEarlierSession = useCallback(() => {
    latestCheck.current += 1;
    endedRef.current = false;
    setAnswer('clear');
  }, [setAnswer]);

  const watch = useSessionWatch(
    answer === 'unknown' && (user !== null || !isPublic || hadSession),
    checkOnce
  );
  useEffect(() => {
    if (answer !== 'unknown') return;
    try {
      setHadSession(hasEvidence());
    } catch {
      setHadSession(false); // storage is blocked in this browser
    }
  }, [answer, isPublic, hasEvidence]);

  useEffect(() => {
    alive.current = true;
    // While a page is open, a lost connection or a request without an answer is a reason to check once. The line appears only
    // if that check gets no answer either.
    const check = () => {
      if (!userRef.current || answerRef.current === 'unknown') return;
      lastDoubt.current = Date.now();
      void checkOnce();
    };
    onDoubt(() => {
      if (answerRef.current === 'none') setIsSlow(true);
      else if (Date.now() - lastDoubt.current >= SESSION_DOUBT_GAP_MS) check();
    });
    window.addEventListener('offline', check);
    return () => {
      alive.current = false;
      onDoubt(null);
      window.removeEventListener('offline', check);
    };
  }, [checkOnce, onDoubt]);

  useEffect(() => {
    if (answer === 'clear') return setIsSlow(false);
    const timer = setTimeout(() => setIsSlow(true), SESSION_SLOW_MS);
    return () => clearTimeout(timer);
  }, [answer]);

  const watchNow = watch.tryNow;
  const tryNow = useCallback(() => {
    if (answerRef.current === 'unknown') watchNow();
    else void checkOnce();
  }, [checkOnce, watchNow]);

  const line: ConnectionLineState = {
    visible: watch.visible || (isSlow && answer !== 'clear' && user === null && !isPublic),
    trying: watch.trying,
    tryNow,
  };
  return {
    user,
    setUser,
    /** Nobody is confirmed and nobody is refused: show neither the page nor /login. */
    isWaiting: answer === 'none' || (answer === 'unknown' && user === null && !isPublic),
    runCheck,
    leaveEarlierSession,
    endedRef,
    line,
  };
}
