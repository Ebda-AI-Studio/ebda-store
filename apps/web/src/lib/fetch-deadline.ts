/**
 * Every server-side read the storefront makes has a deadline (audit 2026-12-17 item 12, top-10 row 5).
 * A read that never answers used to hold a render until the platform killed it; now it ends after a fixed time with a
 * `FetchDeadlineError`, and the caller decides what an honest answer is:
 *
 *   PRIMARY content (the products of a list, a product, categories, bundles, blog, a custom page, the home sections):
 *     let the error go. The route's error boundary / 5xx shows "try again" and nothing is cached. A catch-all that
 *     turns a failed read into `[]`, `null` or a 404 must call `rethrowDeadline(e)` first, or use
 *     `.catch(nullUnlessDeadline)`. Never an empty page presented as the truth.
 *   OPTIONAL extras (testimonials, a tag row, the COD badge, design defaults): the existing fallback stays and the
 *     section is hidden. Use `OPTIONAL_READ_DEADLINE_MS` so a slow extra cannot hold the page.
 *
 * It RACES a timer against the fetch instead of passing an AbortSignal, on purpose: Next skips its per-render request
 * memoisation for any fetch that carries a `signal` (next/dist/server/lib/dedupe-fetch.js), so the product page and its
 * `generateMetadata` would each hit the API. Racing keeps that dedupe, and an answer that arrives after the deadline
 * still fills Next's data cache for the next request.
 *
 * NOT for writes or anything that takes money: cutting those off leaves the outcome unknown. The guard
 * (tests/unit/server-fetch-has-deadline.test.ts) lists the call sites that are exempt and why.
 * The deadline covers the time to the response headers, not a body that stalls after them.
 */

/** A read the page cannot render without. */
// pq-allow(unused-export): the default deadline; tests/unit/web-fetch-deadline.test.ts pins it
export const READ_DEADLINE_MS = 8_000;
/** An extra the page can do without (hidden when it fails). */
export const OPTIONAL_READ_DEADLINE_MS = 3_000;

// pq-allow(unused-export): thrown to callers and asserted in tests/unit/web-fetch-deadline.test.ts
export class FetchDeadlineError extends Error {
  readonly deadlineMs: number;
  constructor(deadlineMs: number) {
    // No URL here: order and unsubscribe links carry a secret in the path or the query.
    super(`server fetch exceeded its ${deadlineMs} ms deadline`);
    this.name = 'FetchDeadlineError';
    this.deadlineMs = deadlineMs;
  }
}

type DeadlineInit = RequestInit & {
  /** Override the default deadline for this call, in milliseconds. */
  deadlineMs?: number;
};

export function fetchWithDeadline(
  input: Parameters<typeof fetch>[0],
  init: DeadlineInit = {}
): Promise<Response> {
  const { deadlineMs = READ_DEADLINE_MS, ...rest } = init;
  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      reject(new FetchDeadlineError(deadlineMs));
    }, deadlineMs);
    fetch(input, rest).then(
      response => {
        clearTimeout(timer);
        if (settled) {
          // Too late for this caller: release the connection instead of leaving an unread body.
          void response.body?.cancel().catch(() => {});
          return;
        }
        settled = true;
        resolve(response);
      },
      error => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(error);
        }
      }
    );
  });
}

export function isDeadlineError(error: unknown): error is FetchDeadlineError {
  return error instanceof FetchDeadlineError;
}

/** First line of a catch block that falls back: a missed deadline is never swallowed into an empty answer. */
export function rethrowDeadline(error: unknown): void {
  if (isDeadlineError(error)) throw error;
}

/** `.catch(nullUnlessDeadline)`: the existing "null on failure" read, except that a missed deadline stays an error. */
export function nullUnlessDeadline(error: unknown): null {
  rethrowDeadline(error);
  return null;
}
