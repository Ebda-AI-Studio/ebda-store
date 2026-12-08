/**
 * A signed-in shopper on a shop's own domain: each storefront write is accepted by the real
 * `csrfProtection`, the way the client now sends it.
 *
 * In the browser the shop calls its own address, so any raw write carries the shopper's
 * sign-in cookie. `csrfProtection` skips `/public/` writes only when no auth cookie is attached;
 * with one it wants X-Session-ID + X-CSRF-Token, which only the ApiClient sends. The cookie jar
 * below attaches the cookie unless the request says `credentials: 'omit'`, as a browser does.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { csrfProtection, generateCsrfToken } from '@api/middleware/security';
import { config } from '@api/config';
import { rawFetchCalls } from '../helpers/storefront-fetch-calls';

const SHOP = 'https://shop-own-domain.example';
const USER = 'shopper-1';
const ORIGINAL_FETCH = globalThis.fetch;

const cookie = jwt.sign(
  { userId: USER, email: 'a@example.test', role: 'customer', tv: 0 },
  config.jwtSecret,
  { expiresIn: '30m', issuer: 'ebda-api', audience: 'ebda-app' }
);

/**
 * What the API's middleware answers for a request the browser would send. csrfProtection checks a
 * cookie's identity asynchronously, so this waits for its verdict: `next()` is a 200, a response is
 * its status. A verdict that never comes fails the test instead of reading as a pass.
 */
function serverAnswer(
  url: string,
  init: { credentials?: string; headers?: unknown }
): Promise<number> {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries((init.headers ?? {}) as Record<string, string>)) {
    headers[k.toLowerCase()] = v;
  }
  const req = {
    path: new URL(url, SHOP).pathname,
    method: 'POST',
    cookies: init.credentials === 'omit' ? {} : { token: cookie },
    headers: { 'content-type': 'application/json', origin: SHOP, ...headers },
  } as unknown as Request;
  return new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('csrfProtection gave no verdict')), 2000);
    const done = (code: number) => {
      clearTimeout(timer);
      resolve(code);
    };
    let status = 200;
    const res = {
      status(c: number) {
        status = c;
        return this;
      },
      json: () => {
        done(status);
        return res;
      },
    } as unknown as Response;
    csrfProtection(req, res, (() => done(200)) as unknown as NextFunction);
  });
}

const asyncAnswer = serverAnswer;

describe('raw call, signed-in shopper, own domain (the bug)', () => {
  it('a cookie-carrying write to /public/ is refused', async () => {
    expect(await asyncAnswer('/api/v1/public/s1/views', {})).toBe(403);
    expect(await asyncAnswer('/api/v1/public/campaigns/unsubscribe', {})).toBe(403);
  });
});

describe('how the client sends each write now', () => {
  const store: Record<string, string> = {};
  beforeEach(() => {
    vi.resetModules();
    for (const k of Object.keys(store)) delete store[k];
    const ls = {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => void (store[k] = String(v)),
      removeItem: (k: string) => void delete store[k],
    } as unknown as Storage;
    vi.stubGlobal('localStorage', ls);
    vi.stubGlobal('window', { localStorage: ls, navigator: { userAgent: 'x' } });
    vi.stubGlobal('navigator', { userAgent: 'x' });
  });
  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
    vi.unstubAllGlobals();
  });

  it('product view: keepalive fetch without cookies', async () => {
    const sent: Array<[string, RequestInit]> = [];
    globalThis.fetch = vi.fn(async (u: unknown, i?: RequestInit) => {
      sent.push([String(u), i ?? {}]);
      return { ok: true } as Response;
    }) as never;
    const { api } = await import('@web/lib/api');
    api.beaconProductView('0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f', 'p1', 's1');
    expect(sent).toHaveLength(1);
    expect(sent[0][1].keepalive).toBe(true);
    expect(await asyncAnswer(sent[0][0], sent[0][1] as never)).toBe(200);
  });

  it('push subscribe: through the ApiClient with the token headers', async () => {
    store.sessionId = 'sess_test';
    store.csrfToken = await generateCsrfToken('sess_test', USER);
    const sent: Array<[string, RequestInit]> = [];
    globalThis.fetch = vi.fn(async (u: unknown, i?: RequestInit) => {
      sent.push([String(u), i ?? {}]);
      return {
        ok: true,
        status: 201,
        json: async () => ({ success: true }),
      } as unknown as Response;
    }) as never;
    const { api } = await import('@web/lib/api');
    const r = await api.post('/public/s1/push/subscribe', { endpoint: 'e' });
    expect(r.success).toBe(true);
    expect(sent[0][1].credentials).toBe('include'); // the cookie rides, so the headers must too
    expect(await asyncAnswer(sent[0][0], sent[0][1] as never)).toBe(200);
  });

  it('push subscribe with a wrong token is refused (the check can fail)', async () => {
    store.sessionId = 'sess_test';
    store.csrfToken = 'not-the-minted-token';
    await generateCsrfToken('sess_test', USER);
    const sent: Array<[string, RequestInit]> = [];
    globalThis.fetch = vi.fn(async (u: unknown, i?: RequestInit) => {
      sent.push([String(u), i ?? {}]);
      return {
        ok: false,
        status: 403,
        json: async () => ({ success: false }),
      } as unknown as Response;
    }) as never;
    const { api } = await import('@web/lib/api');
    await api.post('/public/s1/push/subscribe', { endpoint: 'e' });
    expect(await asyncAnswer(sent[0][0], sent[0][1] as never)).toBe(403);
  });

  it('unsubscribe, sms unsubscribe, review, affiliate: no cookies, accepted', async () => {
    const wanted = [
      'app/unsubscribe/UnsubscribeClient.tsx',
      'app/sms-unsubscribe/SmsUnsubscribeClient.tsx',
      'app/review/[orderId]/[productId]/ReviewForm.tsx',
      'app/affiliate/page.tsx',
    ];
    const calls = rawFetchCalls().filter(c => c.isWrite && wanted.includes(c.file));
    expect(calls.map(c => c.file).sort()).toEqual([...wanted].sort());
    for (const c of calls) {
      const init = { credentials: c.omitsCookies ? 'omit' : 'include' };
      expect(await asyncAnswer('/api/v1/public/x/y', init), c.file).toBe(200);
    }
  });
});
