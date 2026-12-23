/**
 * PROD-READONLY-DRILL-1221 (Ahmad): the super_admin gold feed probe asks every source ONCE, returns the safe reason codes, and never
 * pages, writes or retries.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import request from 'supertest';

vi.mock('../../apps/api/src/middleware/auth', () => ({
  authenticate: (req: any, res: any, next: any) => {
    if (!req.headers['x-user']) return res.status(401).json({ success: false });
    req.user = JSON.parse(String(req.headers['x-user']));
    next();
  },
  authorize:
    (...roles: string[]) =>
    (req: any, res: any, next: any) =>
      roles.includes(req.user.role) ? next() : res.status(403).json({ success: false }),
}));
vi.mock('../../apps/api/src/middleware/require-mfa', () => ({
  requireMfaEnrolled: (req: any, res: any, next: any) =>
    req.user.mfaEnrolled ? next() : res.status(403).json({ success: false, error: 'MFA' }),
}));

import { probeGoldFeed } from '../../apps/api/src/services/gold-rate/feed/probe';
import { goldFeed } from '../../apps/api/src/services/gold-rate/feed/adapter';
import { resetUsdEgpMemo, USD_RATES_URL } from '../../apps/api/src/services/gold-rate/feed/er-api';
import { GOLD_SPOT_URL } from '../../apps/api/src/services/gold-rate/feed/gold-api';
import { FALLBACK_URLS } from '../../apps/api/src/services/gold-rate/feed/currency-api';
import { isLimiter } from '../helpers/rate-limit-walk';
import { adminGoldFeedProbeRoutes } from '../../apps/api/src/routes/admin-gold-feed-probe.routes';

const fx = (f: string) =>
  JSON.parse(readFileSync(path.resolve(__dirname, '../fixtures/gold-feed', f), 'utf8'));
const OK = {
  [GOLD_SPOT_URL]: fx('primary-xau.json'),
  [USD_RATES_URL]: fx('primary-usd-rates.json'),
  [FALLBACK_URLS[0]]: fx('fallback-usd-jsdelivr.json'),
  [FALLBACK_URLS[1]]: fx('fallback-usd-pages.json'),
} as Record<string, unknown>;
const NOW = new Date('2026-10-22T09:15:00Z');

const fetchOf =
  (routes: Record<string, unknown>, calls: string[] = []) =>
  async (url: string) => {
    calls.push(url);
    const r = routes[url];
    if (r === 'throw') throw new Error('https://example.test/?token=fake-secret');
    if (r === 'timeout') throw new DOMException('timed out', 'TimeoutError');
    if (typeof r === 'number') return { ok: false, status: r, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => r };
  };

beforeEach(() => resetUsdEgpMemo());

describe('probeGoldFeed', () => {
  it('asks all four sources exactly once, including the second fallback mirror a normal run skips', async () => {
    const calls: string[] = [];
    const p = await probeGoldFeed({ fetchImpl: fetchOf(OK, calls) as never, now: () => NOW });
    expect([...calls].sort()).toEqual([GOLD_SPOT_URL, USD_RATES_URL, ...FALLBACK_URLS].sort());
    expect(p.sources.map(s => [s.source, s.ok])).toEqual([
      ['spot', true],
      ['fx', true],
      ['currency-cdn', true],
      ['currency-mirror', true],
    ]);
    expect(p.canQuote).toBe(true);
    expect(p.checkedAt).toBe(NOW.toISOString());
  });

  it('returns the safe reason code per failed source, never a retry, URL, body or thrown message', async () => {
    const calls: string[] = [];
    const routes = {
      ...OK,
      [GOLD_SPOT_URL]: 503,
      [USD_RATES_URL]: { detail: 'private-provider-payload' },
      [FALLBACK_URLS[0]]: 'throw',
      [FALLBACK_URLS[1]]: 'timeout',
    };
    const p = await probeGoldFeed({ fetchImpl: fetchOf(routes, calls) as never, now: () => NOW });
    expect(calls).toHaveLength(4); // a 503 and a dropped connection are NOT retried here
    expect(Object.fromEntries(p.sources.map(s => [s.source, s.reason]))).toEqual({
      spot: { code: 'http', status: 503 },
      fx: { code: 'schema' },
      'currency-cdn': { code: 'network' },
      'currency-mirror': { code: 'timeout' },
    });
    expect(p.canQuote).toBe(false);
    expect(JSON.stringify(p)).not.toMatch(/https?:|fake-secret|private-provider-payload/);
  });

  it('one working fallback mirror is enough to quote', async () => {
    const p = await probeGoldFeed({
      fetchImpl: fetchOf({ ...OK, [GOLD_SPOT_URL]: 500, [FALLBACK_URLS[0]]: 500 }) as never,
      now: () => NOW,
    });
    expect(p.canQuote).toBe(true);
  });

  it('does not read or write the reused USD/EGP response the cron relies on', async () => {
    // primed by a normal run: the probe still asks the provider
    await goldFeed({ fetchImpl: fetchOf(OK) as never, now: () => NOW }).fetch(
      new AbortController().signal
    );
    const calls: string[] = [];
    await probeGoldFeed({ fetchImpl: fetchOf(OK, calls) as never, now: () => NOW });
    expect(calls.filter(c => c === USD_RATES_URL)).toHaveLength(1);
    // and a probe does not prime it: the next normal run still asks
    resetUsdEgpMemo();
    await probeGoldFeed({ fetchImpl: fetchOf(OK) as never, now: () => NOW });
    const after: string[] = [];
    await goldFeed({ fetchImpl: fetchOf(OK, after) as never, now: () => NOW }).fetch(
      new AbortController().signal
    );
    expect(after.filter(c => c === USD_RATES_URL)).toHaveLength(1);
  });
});

describe('GET /admin/gold-feed-probe', () => {
  const app = express();
  app.use('/admin', adminGoldFeedProbeRoutes);
  const as = (user: Record<string, unknown> | null) => {
    const r = request(app).get('/admin/gold-feed-probe');
    return user ? r.set('x-user', JSON.stringify(user)) : r;
  };

  it('is super_admin + MFA only: anonymous 401, store admin 403, super admin without MFA 403, no provider request made', async () => {
    const spy = vi.fn(fetchOf(OK));
    vi.stubGlobal('fetch', spy);
    expect((await as(null)).status).toBe(401);
    expect((await as({ role: 'store_admin', mfaEnrolled: true })).status).toBe(403);
    expect((await as({ role: 'super_admin', mfaEnrolled: false })).status).toBe(403);
    expect(spy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('a super admin with MFA gets the per-source codes, uncached', async () => {
    vi.stubGlobal('fetch', vi.fn(fetchOf({ ...OK, [GOLD_SPOT_URL]: 502 })));
    const res = await as({ role: 'super_admin', mfaEnrolled: true });
    vi.unstubAllGlobals();
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.data.sources[0]).toEqual({
      source: 'spot',
      ok: false,
      reason: { code: 'http', status: 502 },
    });
  });

  it('the chain is authenticate, MFA, super_admin, then a rate limiter, then the handler', () => {
    const stack = (adminGoldFeedProbeRoutes as unknown as { stack: any[] }).stack;
    const layer = stack.find(l => l.route?.path === '/gold-feed-probe');
    const chain = layer.route.stack.map((h: any) => h.handle);
    expect(chain).toHaveLength(5);
    const limiter = chain[3];
    expect(isLimiter(limiter)).toBe(true);
  });

  it('can never page or write: the route and probe import no alert, audit, database or store module', () => {
    const read = (f: string) =>
      readFileSync(path.resolve(__dirname, '../../apps/api/src', f), 'utf8').replace(
        /\/\*[\s\S]*?\*\//g,
        ''
      );
    for (const src of [
      read('routes/admin-gold-feed-probe.routes.ts'),
      read('services/gold-rate/feed/probe.ts'),
    ])
      expect(src).not.toMatch(
        /sendAlert|alerts\.service|auditLog|storeDb|prisma|GoldRateService|redis/
      );
  });
});
