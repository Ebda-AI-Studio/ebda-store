import { hstsValueForHost } from '@ebda/shared';

/**
 * Ruling HSTS-HOST-CLASS-1: per-request security headers for apps/web, decided by host class (`hstsValueForHost`).
 *
 * `next.config.js headers()` and `public/_headers` are static, so they cannot say "max-age only on a merchant's own
 * domain". The Worker wrapper (sentry-worker-entry.ts) and the middleware both call this and SET (never append) the
 * header, so every response carries exactly one value, whichever layer it came through.
 */

const BASELINE: ReadonlyArray<readonly [string, string]> = [
  ['X-Content-Type-Options', 'nosniff'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
];

/** Mutates `headers`: one HSTS value for `host`; on a redirect also the baseline pages get from next.config (no CSP). */
export function applyHostSecurityHeaders(headers: Headers, host: string, status: number): void {
  headers.set('Strict-Transport-Security', hstsValueForHost(host));
  if (status >= 300 && status < 400) {
    for (const [k, v] of BASELINE) if (!headers.has(k)) headers.set(k, v);
  }
}

/** A copy of `res` carrying the host-class headers (responses from fetch/Response.redirect have immutable headers). */
export function withHostSecurityHeaders(res: Response, requestUrl: string): Response {
  // A WebSocket upgrade has no headers to set and must keep its `webSocket` handle.
  if (res.status === 101) return res;
  let host = '';
  try {
    host = new URL(requestUrl).host;
  } catch {
    // unparsable URL: empty host takes the safe value
  }
  const out = new Response(res.body, res);
  applyHostSecurityHeaders(out.headers, host, out.status);
  return out;
}
