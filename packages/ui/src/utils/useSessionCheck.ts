'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  accountMark,
  recordAccount,
  setAccountHandlers,
  setPageAccount,
  watchAccount,
} from './session-account';
import { freshTokensRefused } from './session-answer';
import type { SessionWatchAnswer } from './session-watch';
import { useSessionWatch } from './useSessionWatch';

/** The answer of one check in api.ts (admin and orders share the shape). */
type SessionCheckAnswer =
  | { status: 'authenticated'; user: unknown }
  | { status: 'signed-out' | 'throttled' | 'unavailable' | 'superseded' };

type Check = (options: {
  isCurrent: () => boolean;
  /** False on a public page: a retry there only reads who is signed in and never renews anything. */
  mayRenew: boolean;
}) => Promise<SessionCheckAnswer>;

/** A failing request is a reason to check the session at most this often. */
const SESSION_DOUBT_GAP_MS = 30_000;

/** A page that waits this long for the first answer says why, instead of turning a spinner until the time limit. */
const SESSION_SLOW_MS = 8_000;

/** After this long without a clear answer the waiting page also offers to sign in again. Nothing is ended for it. */
const SESSION_LONG_MS = 120_000;

/** What the person sees while the answer is unknown. */
export interface ConnectionLineState {
  visible: boolean;
  trying: boolean;
  tryNow: () => void;
  /** It takes long: offer the sign-in page too. */
  offerSignIn: boolean;
}

/**
 * Who is signed in, as far as the server has CONFIRMED it on this page.
 *
 *  - a clear "signed in" sets `user`, a clear refusal removes it (the app then goes to /login);
 *  - no clear answer changes neither: a person confirmed on this page keeps the page and the typed text, anybody else is shown
 *    nothing (`isWaiting`), and the watch asks again until the answer is clear;
 *  - another account in the same browser closes the page.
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
  /** Another account signed in: drop what this page holds in memory. The shared storage is the other person's now. Stable. */
  onOtherAccount: () => void;
  /** Remove what is stored in this browser for the person before. Must be stable. */
  forgetPerson: () => void;
}) {
  const { checkOnce: once, isPublic, hasEvidence, onDoubt, onOtherAccount, forgetPerson } = config;
  const [user, setUserState] = useState<U | null>(null);
  const [answer, setAnswerState] = useState<'none' | 'unknown' | 'clear'>('none');
  const [isSlow, setIsSlow] = useState(false);
  const [isLong, setIsLong] = useState(false);
  const [hadSession, setHadSession] = useState(false);
  // The same values for callbacks that outlive a render.
  const userRef = useRef<U | null>(null);
  const answerRef = useRef(answer);
  const latestCheck = useRef(0);
  const lastDoubt = useRef(-Infinity);
  /**
   * Set after the session of somebody at work on this page was ended, as opposed to a visitor without one. `again` = the person
   * has to sign in again, and the page that was open is not offered to whoever signs in next.
   */
  const endedRef = useRef<false | 'ended' | 'again'>(false);
  const alive = useRef(true);
  const isPublicRef = useRef(isPublic);
  useEffect(() => {
    isPublicRef.current = isPublic;
  }, [isPublic]);

  const setUser = useCallback((next: U | null) => {
    userRef.current = next;
    setPageAccount(next?.id);
    setUserState(next);
  }, []);
  const setAnswer = useCallback((next: 'unknown' | 'clear') => {
    answerRef.current = next;
    setAnswerState(next);
  }, []);

  /** Somebody else signed in in this browser: this page shows and sends nothing more, and no running check may reopen it. */
  const closeForOtherAccount = useCallback(() => {
    if (!userRef.current) return;
    latestCheck.current += 1;
    endedRef.current = 'again';
    setUser(null);
    setAnswer('clear');
    onOtherAccount();
  }, [onOtherAccount, setAnswer, setUser]);

  useEffect(() => {
    setAccountHandlers({ close: closeForOtherAccount, forget: forgetPerson });
    const stopWatching = watchAccount();
    return () => {
      stopWatching();
      setAccountHandlers(null);
      setPageAccount(null);
    };
  }, [closeForOtherAccount, forgetPerson]);

  /** Run one check and apply its answer. Only the newest check may touch state. */
  const runCheck = useCallback(
    async (check: Check): Promise<SessionWatchAnswer> => {
      const id = ++latestCheck.current;
      // A check can outlive the component (a slow answer, a pause): its answer is dropped then.
      const isCurrent = () => alive.current && latestCheck.current === id;
      let result: SessionCheckAnswer;
      try {
        result = await check({ isCurrent, mayRenew: !isPublicRef.current });
      } catch {
        result = { status: 'unavailable' };
      }
      if (!isCurrent()) return 'unknown';
      const known = userRef.current;
      switch (result.status) {
        case 'authenticated': {
          const next = result.user as U;
          // An open page only confirms itself; it never overrules a newer sign-in.
          if (known?.id !== next.id || !accountMark()) recordAccount(next.id);
          if (known && known.id !== next.id) {
            // The shared cookie belongs to somebody else now: never show one person and act as another.
            closeForOtherAccount();
          } else if (JSON.stringify(known) !== JSON.stringify(next)) {
            // Changed rights or a changed name arrive at once. An equal answer keeps the same object, so an open page does not
            // load again under the typed text.
            setUser(next);
          }
          break;
        }
        case 'signed-out':
          endedRef.current = known ? 'ended' : false;
          setUser(null);
          break;
        case 'superseded':
          break; // a login or a logout happened meanwhile and sets the state itself (#2161)
        default:
          setAnswer('unknown');
          if (freshTokensRefused()) setIsLong(true);
          return result.status === 'throttled' ? 'throttled' : 'unknown';
      }
      setAnswer('clear');
      return 'clear';
    },
    [closeForOtherAccount, setAnswer, setUser]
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
  const isClear = answer === 'clear';
  useEffect(() => {
    if (isClear) return setIsLong(false);
    const timer = setTimeout(() => setIsLong(true), SESSION_LONG_MS);
    return () => clearTimeout(timer);
  }, [isClear]);

  const watchNow = watch.tryNow;
  const tryNow = useCallback(() => {
    if (answerRef.current === 'unknown') watchNow();
    else void checkOnce();
  }, [checkOnce, watchNow]);

  const line: ConnectionLineState = {
    visible: watch.visible || (isSlow && answer !== 'clear' && user === null && !isPublic),
    trying: watch.trying,
    tryNow,
    offerSignIn: isLong,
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
