/**
 * Rate-limit coverage invariant, independent of CodeQL (js/missing-rate-limiting, 2026-11-30 class fix).
 *
 *  1. The GLOBAL limiter (200 mutations / 15 min / IP) is mounted with `app.use` BEFORE the API router, so every
 *     POST/PUT/PATCH/DELETE route is behind it. (It skips GET/HEAD/OPTIONS by design, global-rate-limit-skip.test.ts.)
 *  2. Every AUTHENTICATED GET route has its own limiter (route level or a `router.use` limiter above it) or is in the
 *     shrink-only allow-list tests/unit/fixtures/unlimited-authenticated-gets.json. A new unlimited GET fails here; a listed
 *     route that gained a limiter must be REMOVED from the list (the list may only shrink).
 */
import { loadApiRoutes } from '../helpers/resolve-lazy-routers';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import express from 'express';
import { authenticate } from '@api/middleware/auth';
import {
  isLimiter,
  limitersBeforeSignIn,
  mountPrefix,
  unlimitedAuthenticatedGets,
  type Layer,
} from '../helpers/rate-limit-walk';
import { limitPlanOf } from '@api/middleware/limit-plan';
import {
  adminPollLimiter,
  adminReadLimiter,
  exportLimiter,
  writeLimiter,
} from '@api/middleware/security';
import lifecycleEmailsRoutes from '@api/routes/lifecycle-emails.routes';
import setupGuideRoutes from '@api/routes/setup-guide.routes';
import paymentSettingsRoutes from '@api/routes/payment-settings.routes';
import staffRoutes from '@api/routes/staff.routes';
import aiRoutes from '@api/routes/ai.routes';
import financeRoutes from '@api/routes/finance.routes';
import smartLayerRoutes from '@api/routes/smart-layer.routes';

const chainOf = (router: unknown, method: string, path: string) =>
  (router as { stack: Layer[] }).stack
    .find(l => l.route?.path === path && l.route.methods[method])
    ?.route?.stack.map(h => h.handle) ?? [];

const ALLOW_LIST_CAP = 133;

describe('rate-limit coverage invariant', () => {
  it('the global limiter is an app-level middleware ahead of the API router', async () => {
    const { default: app } = await import('@api/app');
    const layers = (app as unknown as { _router: { stack: Layer[] } })._router.stack;
    const globalAt = layers.findIndex(
      l => isLimiter(l.handle) && limitPlanOf(l.handle)?.name === 'global'
    );
    const apiAt = layers.findIndex(
      l => Array.isArray(l.handle?.stack) && mountPrefix(l) === '/api/v1'
    );
    expect(globalAt, 'global limiter not mounted with app.use').toBeGreaterThan(-1);
    expect(apiAt, 'API router not mounted at /api/v1').toBeGreaterThan(-1);
    expect(globalAt).toBeLessThan(apiAt);
  }, 60_000);

  it('every authenticated GET has a limiter, except the shrink-only allow-list', async () => {
    const api = await loadApiRoutes();
    const found = unlimitedAuthenticatedGets((api as unknown as { stack: Layer[] }).stack);
    const allow = JSON.parse(
      readFileSync(join(__dirname, 'fixtures/unlimited-authenticated-gets.json'), 'utf8')
    ) as { entries: Array<{ route: string; reason: string }> };
    const listed = allow.entries.map(e => e.route);
    // Hard cap = today's count. The list may only SHRINK: lower this number in every PR that limits a route.
    expect(listed.length).toBeLessThanOrEqual(ALLOW_LIST_CAP);
    expect(new Set(listed).size).toBe(listed.length);
    expect(allow.entries.every(e => e.reason.length > 10)).toBe(true);
    expect(
      found.filter(r => !listed.includes(r)),
      'new unlimited authenticated GET'
    ).toEqual([]);
    expect(
      listed.filter(r => !found.includes(r)),
      'now limited or gone: remove from the list'
    ).toEqual([]);
  }, 60_000);

  it('a per-person limiter runs after the sign-in, so staff behind one address do not share it', async () => {
    const api = await loadApiRoutes();
    expect(
      limitersBeforeSignIn((api as unknown as { stack: Layer[] }).stack, [
        adminReadLimiter,
        adminPollLimiter,
        exportLimiter,
      ])
    ).toEqual([]);
  }, 60_000);

  it('the GETs this fix closed run adminReadLimiter after the auth guards', () => {
    for (const [router, path] of [
      [lifecycleEmailsRoutes, '/'],
      [setupGuideRoutes, '/:storeId/setup-guide'],
    ] as const) {
      const chain = chainOf(router, 'get', path);
      const at = chain.indexOf(adminReadLimiter);
      expect(at, path).toBeGreaterThan(chain.indexOf(authenticate));
      expect(chain.length - at).toBe(2); // limiter, then the handler: behind authenticate/authorize/requireStoreAccess
    }
  });

  it('API-READS-1: the AI, bank-statement and anomaly reads run adminReadLimiter once, after authenticate where the route carries it', () => {
    const batch = [
      [aiRoutes, '/settings'],
      [aiRoutes, '/results/seo'],
      [aiRoutes, '/results/recommendations/overview'],
      [aiRoutes, '/usage/log'],
      [financeRoutes, '/:storeId/finance/bank-statements'],
      [financeRoutes, '/:storeId/finance/bank-statements/:sid/transactions'],
      [smartLayerRoutes, '/:storeId/finance/anomalies'],
    ] as const;
    for (const [router, path] of batch) {
      const chain = chainOf(router, 'get', path);
      expect(chain.length, path).toBeGreaterThan(0);
      expect(
        chain.filter(h => h === adminReadLimiter),
        path
      ).toHaveLength(1);
      const auth = chain.indexOf(authenticate);
      if (auth > -1) expect(chain.indexOf(adminReadLimiter), path).toBeGreaterThan(auth);
    }
  });

  it('the 4 s AI job poll spends the poll counter, not the page-load one', () => {
    for (const path of ['/bulk', '/bulk/:jobId']) {
      const chain = chainOf(aiRoutes, 'get', path);
      expect(chain, path).toContain(adminPollLimiter);
      expect(chain, path).not.toContain(adminReadLimiter);
    }
  });

  it('the credential mutations (payment settings, staff removal) sit behind the global mutation limiter, not a per-route one', () => {
    for (const [router, method, path] of [
      [paymentSettingsRoutes, 'post', '/store/:storeId'],
      [paymentSettingsRoutes, 'put', '/store/:storeId/:provider/credentials'],
      [staffRoutes, 'delete', '/invites/:inviteId'],
      [staffRoutes, 'delete', '/:userId'],
    ] as const) {
      const chain = chainOf(router, method, path);
      expect(chain.length, path).toBeGreaterThan(0);
      expect(chain.includes(authenticate)).toBe(true);
      expect(chain.some(isLimiter)).toBe(false); // covered at app level (test 1), not by a duplicate
    }
    expect(isLimiter(writeLimiter)).toBe(true);
  });

  describe('the walker itself', () => {
    const fixture = (limited: boolean, viaUse: boolean) => {
      const r = express.Router();
      if (viaUse) r.use(authenticate);
      if (viaUse && limited) r.use(adminReadLimiter);
      const mw = viaUse ? [] : limited ? [authenticate, adminReadLimiter] : [authenticate];
      r.get('/things', ...mw, (_q, s) => void s.end());
      const root = express.Router();
      root.use('/api', r);
      return (root as unknown as { stack: Layer[] }).stack;
    };
    it('a router.use(authenticate) router with one unlimited GET is reported', () => {
      expect(unlimitedAuthenticatedGets(fixture(false, true))).toEqual(['GET /api/things']);
    });
    it('a per-route authenticate with no limiter is reported', () => {
      expect(unlimitedAuthenticatedGets(fixture(false, false))).toEqual(['GET /api/things']);
    });
    it('a router-level or route-level limiter clears it', () => {
      expect(unlimitedAuthenticatedGets(fixture(true, true))).toEqual([]);
      expect(unlimitedAuthenticatedGets(fixture(true, false))).toEqual([]);
    });
    it('a mount-level authenticate reaches the sub-router below it', () => {
      const sub = express.Router();
      sub.get('/x', (_q, s) => void s.end());
      const root = express.Router();
      root.use('/m', authenticate, sub);
      expect(unlimitedAuthenticatedGets((root as unknown as { stack: Layer[] }).stack)).toEqual([
        'GET /m/x',
      ]);
    });
    it('a limiter scoped to another path does not cover this one', () => {
      const sub = express.Router();
      sub.get('/x', authenticate, (_q, s) => void s.end());
      const root = express.Router();
      root.use('/public', adminReadLimiter);
      root.use('/m', sub);
      expect(unlimitedAuthenticatedGets((root as unknown as { stack: Layer[] }).stack)).toEqual([
        'GET /m/x',
      ]);
    });
  });
});
