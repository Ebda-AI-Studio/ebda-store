/**
 * A store with its AI switched OFF must still be able to READ its own usage history: GET /ai/usage/summary and /ai/usage/log
 * answer 200 (the admin shows "AI is off" beside the past usage) instead of 403 AI_DISABLED_BY_MERCHANT in the console. Anything that
 * could spend AI stays refused while it is off. Real router, real `requireAiEnabled`; only auth, the store backend and the usage
 * reads' data sources are faked.
 */
import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const sw = vi.hoisted(() => ({ enabled: false }));
vi.mock('@api/middleware/auth', () => ({
  authenticate: (_q: unknown, _s: unknown, next: () => void) => next(),
  authorize: () => (_q: unknown, _s: unknown, next: () => void) => next(),
}));
vi.mock('@api/middleware/store-access', () => ({
  requireStoreAccess: (_q: unknown, _s: unknown, next: () => void) => next(),
}));
vi.mock('@api/lib/store-scoped-read', () => ({
  readInStoreContext: (_storeId: string, fn: () => unknown) => fn(),
}));
vi.mock('@api/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/lib/repo-factory')>()),
  storeDb: async () => ({
    store: { findUnique: async () => ({ aiFeaturesEnabled: sw.enabled, status: 'active' }) },
  }),
}));
vi.mock('@api/services/billing/addons.service', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/services/billing/addons.service')>()),
  storeAiDailyLimit: async () => 50,
}));
vi.mock('@api/services/usage-aggregates.service', () => ({
  aiUsageCost: async () => ({ total: null, unpriced: 0 }),
  aiUsageLast30Days: async () => [],
}));
vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<typeof import('@ebda/database')>()),
  prisma: { aiUsage: { count: async () => 3, findMany: async () => [] } },
}));

const STORE = '11111111-1111-4111-8111-111111111111';
async function app() {
  const { default: router } = await import('@api/routes/ai.routes');
  const { errorHandler } = await import('@api/middleware/error-handler');
  const a = express();
  a.use(express.json());
  a.use('/stores/:storeId/ai', router, errorHandler);
  return a;
}

describe('AI usage reads vs the merchant switch', () => {
  it('AI OFF: GET /usage/summary and /usage/log answer 200 with the past usage', async () => {
    sw.enabled = false;
    const a = await app();
    const s = await request(a).get(`/stores/${STORE}/ai/usage/summary`);
    expect(s.status).toBe(200);
    expect(s.body.data).toMatchObject({ today: 3, thisMonth: 3, dailyCap: 50 });
    const l = await request(a).get(`/stores/${STORE}/ai/usage/log`);
    expect(l.status).toBe(200);
    expect(l.body.data).toMatchObject({ total: 3, rows: [] });
  });

  it('AI ON: the same reads still answer 200', async () => {
    sw.enabled = true;
    const a = await app();
    expect((await request(a).get(`/stores/${STORE}/ai/usage/summary`)).status).toBe(200);
    expect((await request(a).get(`/stores/${STORE}/ai/usage/log`)).status).toBe(200);
  });

  it('AI OFF: AI writes and the other reads are still refused 403 AI_DISABLED_BY_MERCHANT', async () => {
    sw.enabled = false;
    const a = await app();
    for (const [method, path] of [
      ['post', '/translate'],
      ['post', '/seo'],
      ['get', '/bulk'],
      ['get', '/results/seo'],
      ['post', '/usage/summary'], // not a GET: the allowlist is method + exact path
      ['get', '/usage/summary/extra'], // not the exact path
    ] as const) {
      const res = await request(a)[method](`/stores/${STORE}/ai${path}`).send({});
      expect(`${method} ${path} ${res.status} ${res.body?.error?.code}`).toBe(
        `${method} ${path} 403 AI_DISABLED_BY_MERCHANT`
      );
    }
  });
});
