/**
 * Time budget for the identity RPCs that sit on every authenticated request (BE:E-1). Beyond it the request fails 503 instead of
 * hanging while it holds a pooled DB client. Kept out of identity-client.ts so a test that mocks that module still gets the real
 * timeout.
 */
import { AppError } from '../middleware/error-handler';

/** Budget for the two identity RPCs that sit on every authenticated request (BE:E-1). Beyond it the request fails 503, it does not hang. */
export const IDENTITY_LIVE_TIMEOUT_MS = 3_000;

/** Race an identity RPC against a timer (the service binding takes no AbortSignal). Fails CLOSED with 503. */
export async function withIdentityTimeout<T>(
  p: Promise<T>,
  label: string,
  ms: number = IDENTITY_LIVE_TIMEOUT_MS
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const start = performance.now();
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new AppError(503, 'IDENTITY_UNAVAILABLE', `Sign-in service timed out (${label})`)
            ),
          ms
        );
      }),
    ]);
  } catch (e) {
    // QA-105 diagnostics: say WHICH call failed and how long it took, so a log line can tell a timeout from a binding / D1 error.
    if (e && typeof e === 'object') {
      Object.assign(e, {
        identityCall: label,
        identityElapsedMs: Math.round(performance.now() - start),
        identityBudgetMs: ms,
      });
    }
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The structured, PII-free log fields for a failed identity call (name, call, elapsed vs budget). Never the message of a token or id. */
export function identityFailureFields(err: unknown): Record<string, unknown> {
  const e = (err ?? {}) as {
    name?: string;
    message?: string;
    identityCall?: string;
    identityElapsedMs?: number;
    identityBudgetMs?: number;
  };
  return {
    errName: e.name ?? typeof err,
    call: e.identityCall ?? 'unknown',
    elapsedMs: e.identityElapsedMs,
    budgetMs: e.identityBudgetMs,
    timedOut: /timed out/.test(e.message ?? ''),
  };
}

/** The runtime's own error for waiting on work whose request is over. Matched by text: it has no code or class. */
export const isEndedRequestError = (err: unknown): boolean =>
  /request that has since ended|different request/i.test(
    String((err as { message?: unknown } | undefined)?.message ?? '')
  );

/** Why an identity call failed, in fixed words only (see {@link identityFailureCause}). */
class IdentityFailure extends Error {
  readonly call: string;
  readonly reason: string;
  constructor(step: string, call: string, reason: string, timing: string) {
    super(`${step}: ${call} ${reason}${timing}`);
    this.name = 'IdentityFailure';
    this.call = call;
    this.reason = reason;
  }
}

/**
 * The SAFE reason behind a "Sign-in service unavailable" 503, attached as the AppError's `cause`: logs and error tracking show
 * it, the HTTP answer never does. Built from fixed words, the call name, the error class and the elapsed time; the upstream
 * message is only matched, never copied. `unknown` as the call means the error did not come from one of this request's own
 * timed calls, so it came out of the shared account-state read (lib/identity-live-cache.ts).
 */
export function identityFailureCause(step: string, err: unknown, callName?: string): Error {
  const f = identityFailureFields(err) as {
    errName: string;
    call: string;
    elapsedMs?: number;
    budgetMs?: number;
    timedOut: boolean;
  };
  const inner = (err as { cause?: unknown } | undefined)?.cause;
  const message = String((err as { message?: unknown } | undefined)?.message ?? '');
  const kind = f.timedOut
    ? 'timed out'
    : isEndedRequestError(err)
      ? 'request ended'
      : /is not (configured|available)$/.test(message)
        ? 'not configured'
        : 'failed';
  const errName = err && /^[A-Za-z_]\w{0,39}$/.test(f.errName) ? f.errName : 'Error';
  const known = inner instanceof IdentityFailure ? inner : undefined;
  return new IdentityFailure(
    step,
    callName ?? (known && f.call === 'unknown' ? known.call : f.call),
    known?.reason ?? `${kind} (${errName})`,
    f.elapsedMs === undefined ? '' : `, ${f.elapsedMs} of ${f.budgetMs} ms`
  );
}
