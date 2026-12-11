/**
 * What the admin and the orders app do when a session check gets NO clear answer (no connection, a time-out, 429, 5xx).
 *
 * "Unknown" is neither signed in nor signed out: nothing protected is shown for it and nobody is sent to /login for it. The
 * watch asks again with growing pauses until the server gives a clear answer. It is built so that an outage on our side is not
 * made worse by every open tab: one attempt at a time, one tab at a time (Web Locks), a random spread on every pause, a hidden
 * tab waits until somebody looks at it.
 */

/** Pauses between attempts; the last one repeats. Each is spread to 50-150 % so tabs and shops do not ask in step. */
const SESSION_WATCH_PAUSES_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000] as const;
/** The server said "slow down": never ask again sooner than about this. */
const SESSION_WATCH_THROTTLED_MIN_MS = 30_000;
/** Even a person pressing the button, or a flapping connection, does not ask more often than this. */
const SESSION_WATCH_MIN_GAP_MS = 1_500;
/** The lock the timed renewal uses too, so one browser has one renewal at a time. Held for one attempt, never for a pause. */
export const SESSION_RENEWAL_LOCK = 'ebda-token-refresh';

/** `clear` = the server said signed in or signed out; the caller has applied it. */
export type SessionWatchAnswer = 'clear' | 'unknown' | 'throttled';

export interface SessionWatchState {
  /** Tell the person: more than one attempt failed, or the browser itself says it is offline. */
  visible: boolean;
  /** An attempt is running now. */
  trying: boolean;
}

export const SESSION_WATCH_IDLE: SessionWatchState = { visible: false, trying: false };

export interface SessionWatch {
  /** Start asking. Does nothing when already running, so a second cause never resets the pauses. */
  start: () => void;
  /** Ask now instead of waiting for the pause to end. */
  tryNow: () => void;
  stop: () => void;
}

/** Longer than any attempt lasts (about 40 s): a tab that still holds the lock is stuck, and this one stops waiting for it. */
const MOST_BUSY_IN_A_ROW = 20;

async function oneTabAtATime<T>(fn: () => Promise<T>): Promise<T | 'busy'> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks?.request) return fn();
  return locks.request(SESSION_RENEWAL_LOCK, { ifAvailable: true }, async lock =>
    lock ? fn() : ('busy' as const)
  );
}

export function createSessionWatch(deps: {
  /** One session check, applied by the caller. A throw counts as unknown. */
  attempt: () => Promise<SessionWatchAnswer>;
  onState: (state: SessionWatchState) => void;
  random?: () => number;
}): SessionWatch {
  const random = deps.random ?? Math.random;
  let run = 0; // 0 = stopped; a new number per start, so an answer of an earlier run changes nothing
  let runs = 0;
  let failures = 0;
  let busyInARow = 0;
  let trying = false;
  let visible = false;
  let lastEnd = -Infinity;
  let overdue = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const publish = () => deps.onState({ visible, trying });
  const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
  const saysOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

  function schedule(ms: number) {
    clearTimeout(timer);
    const gap = lastEnd + SESSION_WATCH_MIN_GAP_MS - Date.now();
    timer = setTimeout(
      () => {
        if (isHidden()) overdue = true;
        else void attempt();
      },
      Math.max(ms, gap, 0)
    );
  }

  async function attempt() {
    const mine = run;
    if (!mine || trying) return;
    clearTimeout(timer);
    overdue = false;
    trying = true;
    publish();
    let answer: SessionWatchAnswer | 'busy';
    try {
      answer = await (busyInARow < MOST_BUSY_IN_A_ROW
        ? oneTabAtATime(deps.attempt)
        : deps.attempt());
    } catch {
      answer = 'unknown';
    }
    if (mine !== run) return;
    trying = false;
    lastEnd = Date.now();
    if (answer === 'clear') return stop();
    if (answer === 'busy') {
      busyInARow += 1;
      if (busyInARow > 2) visible = true;
      // Another tab is asking. This tab still needs its own answer, soon after.
      publish();
      return schedule(1_000 + random() * 2_000);
    }
    busyInARow = 0;
    failures += 1;
    visible = true;
    publish();
    const base =
      SESSION_WATCH_PAUSES_MS[Math.min(failures, SESSION_WATCH_PAUSES_MS.length - 1)] ?? 60_000;
    schedule(
      answer === 'throttled'
        ? Math.max(base, SESSION_WATCH_THROTTLED_MIN_MS) * (1 + random() / 2)
        : base * (0.5 + random())
    );
  }

  // The browser's own "online" is only a reason to ask, never an answer.
  const onOnline = () => {
    if (!trying) schedule(random() * 1_500);
  };
  const onOffline = () => {
    visible = true;
    publish();
  };
  const onVisible = () => {
    if (!isHidden() && overdue) schedule(random() * 500);
  };

  function start() {
    if (run) return;
    run = ++runs;
    failures = 0;
    busyInARow = 0;
    trying = false;
    overdue = false;
    visible = saysOffline();
    publish();
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
      document.addEventListener('visibilitychange', onVisible);
    }
    schedule(SESSION_WATCH_PAUSES_MS[0] * (0.5 + random()));
  }

  function stop() {
    if (!run) return;
    run = 0;
    trying = false;
    visible = false;
    clearTimeout(timer);
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
    }
    publish();
  }

  return {
    start,
    stop,
    tryNow: () => {
      if (run && !trying) schedule(0);
    },
  };
}
