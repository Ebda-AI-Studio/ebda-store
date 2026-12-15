/**
 * The two "Check now" routes through the REAL answer-engine router: the gates sit in front of the handler, in order, on
 * `/stores/:storeId/answer-engine/{scan,gsc}/run-now`. The auth chain is stubbed with the same refusals the real middleware
 * gives (a store you do not own: 403; a plan without the feature: 403 FEATURE_DISABLED), so a route mounted without them,
 * on the wrong path, or with the handler ahead of the gates, fails here.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const h = vi.hoisted(() => ({
  send: vi.fn(),
  role: 'store_admin',
  ownStore: 's-own',
  featureOn: true,
  aiOn: true,
  gates: [] as string[],
}));
vi.mock('@api/lib/inngest/client', () => ({ inngest: { send: h.send } }));
vi.mock('@api/lib/logger', () => ({
  default: { warn: vi.fn(), debug: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock('@api/middleware/auth', () => ({
  authenticate: (req: { user?: unknown }, _s: unknown, next: () => void) => {
    req.user = { userId: 'u1', role: h.role };
    next();
  },
  authorize:
    (...roles: string[]) =>
    (
      req: { user?: { role: string } },
      res: { status: (n: number) => { json: (b: unknown) => void } },
      next: () => void
    ) =>
      roles.includes(req.user?.role ?? '') ? next() : res.status(403).json({ error: 'role' }),
}));
vi.mock('@api/middleware/require-mfa', () => ({
  requireMfaEnrolled: (_q: unknown, _s: unknown, next: () => void) => next(),
}));
vi.mock('@api/middleware/rbac', () => ({
  requirePermission: () => (_q: unknown, _s: unknown, next: () => void) => next(),
}));
vi.mock('@api/middleware/store-access', () => ({
  requireStoreAccess: (
    req: { params: { storeId: string } },
    res: { status: (n: number) => { json: (b: unknown) => void } },
    next: () => void
  ) => {
    h.gates.push('store');
    return req.params.storeId === h.ownStore ? next() : res.status(403).json({ error: 'store' });
  },
}));
vi.mock('@api/middleware/feature-gate', () => ({
  requireFeature:
    () =>
    (
      _q: unknown,
      res: { status: (n: number) => { json: (b: unknown) => void } },
      next: () => void
    ) => {
      h.gates.push('feature');
      return h.featureOn ? next() : res.status(403).json({ error: { code: 'FEATURE_DISABLED' } });
    },
}));
vi.mock('@api/lib/store-ai-switch', () => ({
  assertStoreAiEnabled: async () => {
    if (!h.aiOn) throw Object.assign(new Error('off'), { statusCode: 403 });
  },
}));
vi.mock('@api/services/answer-engine/dashboard.service', () => ({
  getAnswerEngineSummary: vi.fn(),
}));
vi.mock('@api/services/answer-engine/gsc-dashboard.service', () => ({ getGscDashboard: vi.fn() }));

import router from '@api/routes/answer-engine.routes';

const app = express();
app.use('/stores/:storeId/answer-engine', router);
app.use(((e, _q, res, _n) =>
  res
    .status((e as { statusCode?: number }).statusCode ?? 500)
    .end()) as express.ErrorRequestHandler);

const EVENT = { scan: 'answer-engine/scan-requested', gsc: 'gsc/ingest-requested' } as const;

describe.each(['scan', 'gsc'] as const)('POST /stores/:storeId/answer-engine/%s/run-now', kind => {
  let n = 0;
  const post = (store: string) =>
    request(app).post(`/stores/${store}/answer-engine/${kind}/run-now`);
  beforeEach(() => {
    h.send.mockReset().mockResolvedValue({ ids: ['e1'] });
    Object.assign(h, { role: 'store_admin', featureOn: true, aiOn: true, gates: [] });
    h.ownStore = `s-own-${kind}-${++n}`; // a fresh store each test: the hourly limit is per store
  });

  it('the owner of the store, feature on: 202 and the event for that store, store gate before feature gate', async () => {
    expect((await post(h.ownStore)).status).toBe(202);
    expect(h.send).toHaveBeenCalledWith({ name: EVENT[kind], data: { storeId: h.ownStore } });
    expect(h.gates).toEqual(['store', 'feature']);
  });

  it("another merchant's store: 403 and nothing is sent", async () => {
    expect((await post('s-someone-else')).status).toBe(403);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.gates).toEqual(['store']);
  });

  it('a plan without the feature: 403 FEATURE_DISABLED and nothing is sent', async () => {
    h.featureOn = false;
    const r = await post(h.ownStore);
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('FEATURE_DISABLED');
    expect(h.send).not.toHaveBeenCalled();
  });

  it('staff are refused before any gate runs', async () => {
    h.role = 'staff';
    expect((await post(h.ownStore)).status).toBe(403);
    expect(h.gates).toEqual([]);
    expect(h.send).not.toHaveBeenCalled();
  });
});
