import type { NextFunction, Request, Response } from 'express';

/**
 * A fixed minimum response time for POST /auth/forgot-password (register row 765).
 *
 * The route answers an identical body for every address, but the work behind it is not identical: a found account and an
 * unknown address take different paths (store routing, token issue on the DO customer path, the identity service call) and an
 * address the limiters have not seen yet costs a cold limiter shard. Moving all of that after the response is not possible (the
 * answer depends on part of it), so every answer is held until FORGOT_PASSWORD_MIN_MS have passed since the request entered the
 * route chain (the clock starts BEFORE the limiters, which are part of the difference). Work that finishes sooner waits the
 * remainder; the target is no statistically visible difference between found and unknown, not equal medians. Work slower than
 * the floor is not hidden by it: the floor must stay above the slow tail (measured 2026-12-01: unknown ~1.7 s on the live path).
 *
 * The wait is a timer (I/O time, not CPU). A floor of 0 turns it off (tests). The module imports no logger: the caller hands
 * one in, so the same code runs unchanged in the workerd tests.
 */
const FORGOT_PASSWORD_MIN_MS = 2000;

interface Log {
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

function floorMs(): number {
  const raw = process.env.FORGOT_PASSWORD_MIN_MS;
  if (raw === undefined || raw === '') return FORGOT_PASSWORD_MIN_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : FORGOT_PASSWORD_MIN_MS;
}

export function createForgotPasswordClock(log: Log) {
  /** Wait until the floor since the clock started. Never rejects: a hold that cannot run must not turn into a 500 or a hang. */
  async function hold(res: { locals?: Record<string, unknown> }): Promise<void> {
    try {
      const min = floorMs();
      if (min <= 0) return;
      const stamped = res.locals?.forgotPasswordClockStart;
      let start: number;
      if (typeof stamped === 'number') {
        start = stamped;
      } else {
        // The clock middleware must be FIRST in the route chain (a test pins it); if it is not, say so loudly.
        log.error(
          {},
          'forgot-password: response clock missing, the floor is measured from the handler'
        );
        start = Date.now();
      }
      const left = start + min - Date.now();
      if (left > 0) await new Promise<void>(resolve => setTimeout(resolve, left));
    } catch (err) {
      log.warn({ err }, 'forgot-password: the response hold failed, answering without it');
    }
  }

  /**
   * Route middleware (FIRST in the chain, before the rate limiters): stamps the clock, and holds a limiter's own 429 to the same
   * floor (a refusal that arrives early for a limited address must not tell a caller anything). The 429 is sent from a timer,
   * so exactly ONE response may leave: later calls are ignored and logged, a response that already left (any path, e.g. the
   * error handler) wins and the held one is dropped, and a destroyed connection is not written to. A serializer that throws is
   * logged, never an unhandled rejection.
   */
  function start(req: Request, res: Response, next: NextFunction): void {
    res.locals.forgotPasswordClockStart = Date.now();
    let settled = false; // a response has left (or is leaving) through a wrapped method
    let held = false; // a 429 is waiting for the floor
    let sending = false; // inside the real send: Express's json() calls send() and back, those re-entries pass straight through
    for (const method of ['json', 'send'] as const) {
      if (typeof res[method] !== 'function') continue;
      const original = res[method].bind(res) as (body?: unknown) => Response;
      (res as unknown as Record<string, unknown>)[method] = (body?: unknown) => {
        if (sending || res.statusCode !== 429) {
          settled = true;
          return original(body);
        }
        if (held || settled) {
          log.warn({ method, path: req.path }, 'forgot-password: a second response was ignored');
          return res;
        }
        held = true;
        void hold(res)
          .then(() => {
            // read at send time: whatever happened while the floor ran (an error handler answered, the client left)
            if (settled || res.destroyed || res.headersSent || res.writableEnded) {
              log.warn(
                { path: req.path },
                'forgot-password: the held 429 was not sent (already answered or closed)'
              );
              return;
            }
            settled = true;
            sending = true;
            try {
              original(body);
            } finally {
              sending = false;
            }
          })
          .catch(err =>
            log.warn({ err, path: req.path }, 'forgot-password: the held 429 could not be sent')
          );
        return res;
      };
    }
    next();
  }

  // marker: a test pins that this is the FIRST middleware of the route
  return { start: Object.assign(start, { isResponseClock: true as const }), hold };
}
