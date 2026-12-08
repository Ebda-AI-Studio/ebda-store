/**
 * Guard: the storefront never sends a raw write that carries the shopper's sign-in cookie.
 *
 * In the browser a shop on its own domain calls its own address, so a plain `fetch` or a
 * `navigator.sendBeacon` attaches the signed-in shopper's cookie. The API then wants the token
 * headers (X-Session-ID + X-CSRF-Token), which only the ApiClient sends, and answers 403.
 * A write is therefore sent either through the ApiClient (lib/api.ts) or, when it needs no
 * identity, with `credentials: 'omit'`.
 */
import { describe, it, expect } from 'vitest';
import { rawFetchCalls, scanSource, sendBeaconUses } from '../helpers/storefront-fetch-calls';

// lib/api.ts is the ApiClient itself (token headers). verify-email is exempt in the API guard.
// app/api/v1/[...path]/route.ts is the server-side forwarder itself (it builds the upstream headers, no browser cookies).
// ReturnsClient's authFetch is read-only by its own doc and is not listed: a write through it would be flagged.
const ALLOWED_FILES = new Set([
  'lib/api.ts',
  'app/auth/verify-email/VerifyEmailClient.tsx',
  'app/api/v1/[...path]/route.ts',
]);

describe('storefront raw writes', () => {
  it('every raw write outside the ApiClient sends credentials: omit', () => {
    const offenders = rawFetchCalls()
      .filter(c => c.isWrite && !c.omitsCookies && !ALLOWED_FILES.has(c.file))
      .map(c => `${c.file}:${c.line}`);
    expect(offenders).toEqual([]);
  });

  it('finds the writes it is meant to watch (the scan is not empty)', () => {
    const watched = rawFetchCalls()
      .filter(c => c.isWrite && c.omitsCookies)
      .map(c => c.file);
    expect(watched.length).toBeGreaterThanOrEqual(5);
  });

  it('no sendBeacon in the storefront (it always carries the cookie)', () => {
    expect(sendBeaconUses().filter(f => f !== 'builder/preview/editor-inert.ts')).toEqual([]);
  });

  it('sees window.fetch, globalThis.fetch, authFetch and a method that is not a literal', () => {
    const src = [
      "window.fetch('/a', { method: 'POST' });",
      "globalThis.fetch('/b', { method: 'DELETE' });",
      "authFetch('/c', { method: 'PUT', body: '{}' });",
      'fetch(url, { method });',
      "fetch('/ok', { method: 'GET' });",
      "fetch('/ok2', { method: 'POST', credentials: 'omit' });",
    ].join('\n');
    expect(scanSource('x.tsx', src).map(c => [c.isWrite, c.omitsCookies])).toEqual([
      [true, false],
      [true, false],
      [true, false],
      [true, false],
      [false, false],
      [true, true],
    ]);
  });
});
