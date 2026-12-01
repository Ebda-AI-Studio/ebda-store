import type { NextFunction, Request, Response } from 'express';

/**
 * A fixed minimum response time for an enumeration-sensitive answer (register row 765).
 *
 * POST /auth/forgot-password answers an identical body for every address, but the work behind it is not identical: a found
 * account and an unknown address take different paths (store routing, token issue on the DO customer path, the identity
 * service call) and an address the limiters have not seen yet costs a cold limiter shard. Moving all of that after the response
 * is not possible (the answer depends on part of it), so the answer is held until `minMs` have passed since the request
 * entered the route chain (the clock starts BEFORE the limiters, which are part of the difference). Anything that finishes
 * sooner waits the remainder; the target is no statistically visible difference between found and unknown, not equal medians.
 * Work that takes longer than the floor is not hidden by it: the floor must stay above the slow tail (measured 2026-12-01:
 * unknown addresses ~1.7 s median on the live platform path).
 *
 * The wait is I/O time (a timer), not CPU. `minMs <= 0` turns it off (tests).
 */
const FORGOT_PASSWORD_MIN_MS = 2000;

function forgotPasswordMinMs(): number {
  const raw = process.env.FORGOT_PASSWORD_MIN_MS;
  if (raw === undefined || raw === '') return FORGOT_PASSWORD_MIN_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : FORGOT_PASSWORD_MIN_MS;
}

/**
 * Route middleware: stamps the request clock. Put it FIRST in the chain, before the rate limiters. A limiter's own 429 is held
 * to the same floor: an answer that arrives early for a limited address must not tell a caller anything the generic answer
 * does not (the limiters key on the address, so how fast the refusal comes back must not depend on it either).
 */
export function startResponseClock(_req: Request, res: Response, next: NextFunction): void {
  res.locals.responseClockStart = Date.now();
  for (const method of ['json', 'send'] as const) {
    if (typeof res[method] !== 'function') continue;
    const original = res[method].bind(res) as (body?: unknown) => Response;
    (res as unknown as Record<string, unknown>)[method] = (body?: unknown) => {
      if (res.statusCode !== 429) return original(body);
      void holdUntilMinimum(res).then(() => original(body));
      return res;
    };
  }
  next();
}

/** Wait until `minMs` have passed since the clock started (since now, when no clock was stamped). */
export async function holdUntilMinimum(
  res: { locals?: Record<string, unknown> },
  minMs = forgotPasswordMinMs()
): Promise<void> {
  if (minMs <= 0) return;
  const start =
    typeof res.locals?.responseClockStart === 'number' ? res.locals.responseClockStart : Date.now();
  const left = start + minMs - Date.now();
  if (left > 0) await new Promise<void>(resolve => setTimeout(resolve, left));
}
