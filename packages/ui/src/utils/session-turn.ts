/**
 * One turn at a time for everything that writes a session cookie (renewal, sign-in, confirmation, sign-out), so the last accepted
 * sign-in is always the last one written. Tabs of one app share the turn (Web Locks). A browser without Web Locks keeps the same
 * order inside each tab and asks the other tabs to stop.
 *
 * Nobody goes ahead just because the wait was long:
 *  - a renewal that does not end is told to stop. It aborts its requests, and the turn is free only after they are over;
 *  - a closed tab loses the turn at once (the browser does that). A tab that sleeps cannot stop by itself: after
 *    TURN_MAX_AGE_MS its turn passes on, and when it wakes up it renews once more (`renewInTurn`);
 *  - until then the one who waits is refused (`SessionBusyError`) with nothing sent, and can simply try again.
 */
import { exchanged } from './session-answer';
import { ownsToken, recordAccount, tokenSubject } from './session-account';

const TURN_LOCK = 'ebda-session-cookie';
const LET_GO_KEY = 'ebda.turn.letGo';
const STARTED_KEY = 'ebda.turn.started';

/** When the one who waits asks a renewal to stop, and when the wait is over. */
const WAIT = {
  renewal: { askAfter: 30_000, giveUp: 45_000 },
  'sign-in': { askAfter: 3_000, giveUp: 15_000 },
  'sign-out': { askAfter: 0, giveUp: 10_000 },
} as const;
type TurnKind = keyof typeof WAIT;

/** A sign-in or sign-out without an answer ends itself after this, so a dead connection keeps nobody out for long. */
const OWN_LIMIT_MS = 30_000;
/** No living tab needs a turn for this long once somebody waits for it. */
const TURN_MAX_AGE_MS = 60_000;
/** How long a tab that is awake may take to stop after it was asked. */
const STOP_MS = 5_000;
/** The browser drops an aborted request in its own time: the turn stays taken a moment longer. */
const AFTER_ABORT_MS = 250;

/** Another tab still has the turn. Nothing was sent. */
export class SessionBusyError extends Error {
  constructor() {
    super('SESSION_BUSY');
    this.name = 'SessionBusyError';
  }
}

/** This tab slept through its turn and another one took it. */
class TurnLostError extends Error {}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
/** The lock of the browser, never the one Node has for its own threads. */
const locks = () => (typeof window !== 'undefined' ? window.navigator?.locks : undefined);

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage is blocked: the order inside the lock does not need it */
  }
}

/** The renewal of this page that may be told to stop. */
let renewal: AbortController | null = null;

function askToLetGo(): void {
  renewal?.abort();
  store(LET_GO_KEY, `${Date.now()}.${Math.random()}`);
}

/** Since when this page has been waiting without getting the turn. */
let waitingSince: number | null = null;

function turnAge(): number {
  let started = NaN;
  try {
    started = Number(localStorage.getItem(STARTED_KEY) ?? NaN);
  } catch {
    /* storage is blocked */
  }
  const now = Date.now();
  return now - (started <= now ? started : (waitingSince ?? now));
}

/** The order inside one page, for a browser without Web Locks. */
let lastInPage: Promise<void> = Promise.resolve();

async function inPageTurn<T>(wait: AbortSignal, run: () => Promise<T>): Promise<T> {
  const before = lastInPage;
  let free!: () => void;
  const mine = new Promise<void>(resolve => (free = resolve));
  lastInPage = before.then(() => mine);
  try {
    await Promise.race([
      before,
      new Promise<never>((_resolve, reject) =>
        wait.addEventListener('abort', () => reject(new SessionBusyError()))
      ),
    ]);
    return await run();
  } finally {
    free();
  }
}

/** Run `work` as the only one that writes session cookies. `work` must pass `signal` to every request it sends. */
export async function takeSessionTurn<T>(
  kind: TurnKind,
  work: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const manager = locks();
  const control = new AbortController();
  const waiting = new AbortController();
  const { askAfter, giveUp } = WAIT[kind];
  const since = Date.now();
  let got = false;
  let steal = false;

  const tick = () => {
    const waited = Date.now() - since;
    if (waited >= askAfter) askToLetGo();
    if (manager && waited >= askAfter + STOP_MS && turnAge() > TURN_MAX_AGE_MS) steal = true;
    if (steal || waited >= giveUp) waiting.abort();
  };
  waitingSince ??= since;
  const ticker = setInterval(tick, 1_000);

  const run = async (): Promise<T> => {
    got = true;
    clearInterval(ticker);
    waitingSince = null;
    store(STARTED_KEY, String(Date.now()));
    const onStorage = (event: StorageEvent) => {
      if (event.key === LET_GO_KEY) control.abort();
    };
    let limit: ReturnType<typeof setTimeout> | undefined;
    if (kind === 'renewal') {
      renewal = control;
      globalThis.addEventListener?.('storage', onStorage);
    } else {
      limit = setTimeout(() => control.abort(), OWN_LIMIT_MS);
      // Without the shared lock the other tabs are told to stop.
      if (!manager) askToLetGo();
    }
    try {
      return await work(control.signal);
    } finally {
      clearTimeout(limit);
      globalThis.removeEventListener?.('storage', onStorage);
      if (renewal === control) renewal = null;
      if (control.signal.aborted) await sleep(AFTER_ABORT_MS);
    }
  };

  if (askAfter === 0) askToLetGo();
  try {
    if (!manager) return await inPageTurn(waiting.signal, run);
    try {
      return (await manager.request(TURN_LOCK, { signal: waiting.signal }, run)) as T;
    } catch (error) {
      // The turn may have moved on to a living tab in the meantime: that one is not taken away.
      if (got || !steal || turnAge() <= TURN_MAX_AGE_MS) throw error;
    }
    return (await manager.request(TURN_LOCK, { steal: true }, run)) as T;
  } catch (error) {
    if (!got) throw new SessionBusyError();
    // The browser rejects the request of a turn that was taken away while its work is still running.
    if (manager && !control.signal.aborted && (error as Error | null)?.name === 'AbortError') {
      control.abort();
      throw new TurnLostError();
    }
    throw error;
  } finally {
    clearInterval(ticker);
  }
}

function stopIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new Error('The renewal was stopped');
}

/**
 * Renew: a token for whoever the identity cookie belongs to, exchanged for the Store cookie in the same turn, so both cookies
 * belong to one person. `null` = the identity cookie belongs to another account than this page; nothing was exchanged.
 */
export async function renewInTurn<G extends { access_token: string }>(steps: {
  token: (signal: AbortSignal) => Promise<G>;
  exchange: (accessToken: string, signal: AbortSignal) => Promise<unknown>;
  /** A further check of the app before the exchange. */
  isMine?: (accessToken: string) => boolean;
  /** Runs inside the turn, after the exchange. */
  done: (grant: G) => void;
}): Promise<G | null> {
  const renew = async (signal: AbortSignal, forThisPage: boolean): Promise<G | null> => {
    const grant = await steps.token(signal);
    stopIfAborted(signal);
    const token = grant.access_token;
    if (forThisPage && !(ownsToken(token) && (steps.isMine?.(token) ?? true))) return null;
    await exchanged(steps.exchange(token, signal));
    stopIfAborted(signal);
    recordAccount(tokenSubject(token));
    if (forThisPage) steps.done(grant);
    return grant;
  };
  try {
    return await takeSessionTurn('renewal', signal => renew(signal, true));
  } catch (error) {
    // This tab slept through its turn: renew once more, so that both cookies belong to one person.
    if (error instanceof TurnLostError)
      takeSessionTurn('renewal', signal => renew(signal, false)).catch(() => undefined);
    throw error;
  }
}

/** A token for one call to the identity service, only for the account of this page (the request may replace the identity cookie). */
export function tokenForThisPage<G extends { access_token: string }>(
  token: (signal: AbortSignal) => Promise<G>
): Promise<G> {
  return takeSessionTurn('renewal', async signal => {
    const grant = await token(signal);
    if (!ownsToken(grant.access_token)) throw new Error('ACCOUNT_CHANGED');
    return grant;
  });
}
