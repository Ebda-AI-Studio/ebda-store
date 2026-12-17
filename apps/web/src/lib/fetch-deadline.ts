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

import { API_URL } from './api';
import { STORE_UNAVAILABLE_DIGEST } from './store-unavailable';

/** A read the page cannot render without. */
// pq-allow(unused-export): the default deadline; tests/unit/web-fetch-deadline.test.ts pins it
export const READ_DEADLINE_MS = 8_000;
/** An extra the page can do without (hidden when it fails). */
export const OPTIONAL_READ_DEADLINE_MS = 3_000;

// pq-allow(unused-export): thrown to callers and asserted in tests/unit/web-fetch-deadline.test.ts
export class FetchDeadlineError extends Error {
  readonly deadlineMs: number;
  /**
   * The same digest the store resolver sets: Next forwards it to the error boundary, which then shows the "busy, try
   * again" screen, and the edge rewrite answers 503 + Retry-After instead of a bare 500.
   */
  readonly digest = STORE_UNAVAILABLE_DIGEST;
  constructor(deadlineMs: number) {
    // No URL here: order and unsubscribe links carry a secret in the path or the query.
    super(`server fetch exceeded its ${deadlineMs} ms deadline`);
    this.name = 'FetchDeadlineError';
    this.deadlineMs = deadlineMs;
  }
}

/** Same key as `apps/web/render-completeness.ts` (a global, so this bundle needs no import of the Worker's module). */
const INCOMPLETE_HOOK = Symbol.for('ebda.render.incomplete');

type DeadlineInit = RequestInit & {
  /** Override the default deadline for this call, in milliseconds. */
  deadlineMs?: number;
};

/**
 * The request address is rebuilt here from the API's own origin (the configured `API_URL`) plus the path and query of
 * the one the caller named: this helper can only ever reach the API, whatever a caller derived from a request (a store
 * slug, a host, a token). An address on any other origin is refused.
 */
function apiTarget(input: string | URL): string {
  // On the server `API_URL` is the absolute upstream address. (A relative one only exists in the browser, where this
  // helper is never loaded; the base keeps a jsdom component test that imports server code from throwing.)
  const api = new URL(API_URL, 'http://localhost');
  const target = new URL(String(input), api);
  if (target.origin !== api.origin) {
    throw new TypeError('fetchWithDeadline only reaches the API origin');
  }
  return `${api.origin}${target.pathname}${target.search}`;
}

export function fetchWithDeadline(input: string | URL, init: DeadlineInit = {}): Promise<Response> {
  const { deadlineMs = READ_DEADLINE_MS, ...rest } = init;
  let address: string;
  try {
    address = apiTarget(input);
  } catch (error) {
    return Promise.reject(error); // callers' `.catch(...)` chains see it like any other failed read
  }
  // The render that is running now (bound here, because the timer below fires outside its async context).
  const markIncomplete = (globalThis as Record<symbol, unknown>)[INCOMPLETE_HOOK] as
    | (() => (() => void) | undefined)
    | undefined;
  const mark = markIncomplete?.();
  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      // A caller may fall back on this error; the page it renders is then not complete (Ruling RENDER-COMPLETE-1).
      mark?.();
      reject(new FetchDeadlineError(deadlineMs));
    }, deadlineMs);
    fetch(address, rest).then(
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
