/**
 * Row 486 — a citation scan that got no answer was counted as a scanned store: a green weekly run, no
 * row written, nothing for the merchant to see. It now counts as failed, keeps a reason made only of
 * our own words (kind, status, code, error name), raises ONE alert per run, and the dashboard says the
 * last check failed.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  query: vi.fn(),
  create: vi.fn(async () => ({})),
  sendAlert: vi.fn(async () => 'sent'),
  release: vi.fn(async () => undefined),
  cache: new Map<string, unknown>(),
  createFunction: vi.fn((cfg: unknown, handler: unknown) => ({ cfg, handler })),
}));

vi.mock('@ebda/database', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mod: Record<string, any> = {
    runInStoreScope: async (_s: string, fn: () => Promise<unknown>) => fn(),
    prisma: {
      store: { findUnique: async () => ({ domain: 'shop.example', name: 'Shop' }) },
    },
    hasTenantContext: () => false,
  };
  mod.withStore = (_id: string, fn: (tx: unknown) => unknown) => fn(mod.prisma);
  return mod;
});
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: async () => ({ answerEngineCheck: { findMany: async () => [] } }),
  storeWriter: async () => ({ answerEngineCheck: { create: h.create } }),
}));
vi.mock('@api/lib/inngest/client', () => ({ inngest: { createFunction: h.createFunction } }));
vi.mock('@api/services/feature.service', () => ({
  featureService: {
    isFeatureEnabled: vi.fn(async () => true),
    selectEnabled: async (ids: string[]) => ids,
  },
}));
vi.mock('@api/services/ai.service', () => ({ recordUsage: vi.fn() }));
vi.mock('@api/services/answer-engine/budget', () => ({
  isPaidEngineOverBudget: vi.fn(async () => false),
}));
vi.mock('@api/services/answer-engine/registry', () => ({
  getEnabledProviders: async () => [{ engine: 'gemini', query: h.query }],
}));
vi.mock('@api/services/answer-engine/prompts', () => ({
  generatePrompts: async () => [
    { text: 'best honey', locale: 'en' },
    { text: 'best dates', locale: 'en' },
  ],
}));
vi.mock('@api/services/answer-engine/gemini.provider', () => ({
  resetGeminiGroundingWarnOnce: vi.fn(),
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: h.sendAlert }));
vi.mock('@api/services/redis.service', () => ({
  redis: {
    get: async (k: string) => h.cache.get(k) ?? null,
    set: async (k: string, v: unknown) => void h.cache.set(k, v),
    delete: async (k: string) => void h.cache.delete(k),
  },
}));
vi.mock('@api/middleware/answer-engine-run-now', () => ({ releaseScanHour: h.release }));
vi.mock('@api/lib/store-ai-switch', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/lib/store-ai-switch')>()),
  isStoreAiEnabled: async () => true,
}));
vi.mock('@api/lib/store-plan', () => ({ readStorePlan: async () => ({ plan: 'professional' }) }));
vi.mock('@api/lib/jobs/store-db', () => ({
  allStoresDirectory: async () => [{ id: 's1' }, { id: 's2' }],
  withStoreDb: async (_s: string, fn: (db: unknown) => unknown) => fn({}),
}));
vi.mock('@api/lib/postgres-present', () => ({ postgresRemovedOnThisWorker: () => true }));
vi.mock('@api/lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@api/lib/ai-plan-eligibility', () => ({ isAiEligiblePlan: () => true }));

import { AI_QUOTA_STORE_DAILY_CODE } from '@api/lib/ai-quota';
import {
  answerEngineCitationScanCron,
  answerEngineScanOnDemand,
} from '@api/lib/inngest/functions/answer-engine-citation-scan';
import { readScanFailure } from '@api/services/answer-engine/scan-failure';

const step = { run: async (_id: string, fn: () => unknown) => fn() };
const cron = () =>
  (
    answerEngineCitationScanCron as unknown as {
      handler: (ctx: { step: typeof step }) => Promise<Record<string, number>>;
    }
  ).handler({ step });

const SECRET = 'AIza-not-a-real-key: provider text about best honey';

beforeEach(() => {
  vi.clearAllMocks();
  h.cache.clear();
});

async function expectFailedRun(reason: Record<string, unknown>) {
  const out = await cron();
  expect(out).toMatchObject({ scannedStores: 0, failedStores: 2, totalChecks: 0 });
  expect(h.create).not.toHaveBeenCalled();
  expect(h.sendAlert).toHaveBeenCalledTimes(1); // one per run, not one per store
  const failure = await readScanFailure('s1');
  expect(failure).toMatchObject(reason);
  const alert = JSON.stringify(h.sendAlert.mock.calls[0]);
  expect(alert).toContain(String(reason.kind));
  expect(alert + JSON.stringify(failure)).not.toContain('AIza');
}

describe('a citation scan with no answer does not count as scanned', () => {
  it('a thrown call', async () => {
    h.query.mockRejectedValue(
      Object.assign(new Error(SECRET), { code: 'GEMINI_API_ERROR', cause: { status: 403 } })
    );
    await expectFailedRun({ kind: 'provider_error', status: 403, code: 'GEMINI_API_ERROR' });
  });

  it('a refused quota', async () => {
    h.query.mockRejectedValue(
      Object.assign(new Error(SECRET), { code: AI_QUOTA_STORE_DAILY_CODE, statusCode: 429 })
    );
    await expectFailedRun({ kind: 'quota_cap_reached', status: 429 });
  });

  it('an empty answer', async () => {
    h.query.mockResolvedValue({ text: '  ', citedUrls: [] });
    await expectFailedRun({ kind: 'empty_answer' });
  });

  it('"Check now" that gets no answer alerts once and gives the hour back', async () => {
    h.query.mockRejectedValue(new Error(SECRET));
    const run = (
      answerEngineScanOnDemand as unknown as {
        handler: (ctx: {
          event: { data: { storeId: string } };
          step: typeof step;
        }) => Promise<unknown>;
      }
    ).handler;
    await run({ event: { data: { storeId: 's1' } }, step });
    expect(await readScanFailure('s1')).toMatchObject({ kind: 'provider_error' });
    expect(h.release).toHaveBeenCalledWith('s1');
    expect(h.sendAlert).toHaveBeenCalledTimes(1);
  });

  it('"Check now" that bought answers it could not save keeps the hour used', async () => {
    h.query.mockResolvedValue({ text: 'answer', citedUrls: [] });
    // once per prompt: `clearAllMocks` would keep a lasting rejection for the next test
    h.create
      .mockRejectedValueOnce(new Error('d1 down'))
      .mockRejectedValueOnce(new Error('d1 down'));
    const run = (
      answerEngineScanOnDemand as unknown as {
        handler: (ctx: {
          event: { data: { storeId: string } };
          step: typeof step;
        }) => Promise<unknown>;
      }
    ).handler;
    await run({ event: { data: { storeId: 's1' } }, step });
    expect(await readScanFailure('s1')).toMatchObject({ kind: 'write_failed' });
    expect(h.release).not.toHaveBeenCalled();
  });

  it('a later good scan clears the failure and raises nothing', async () => {
    h.query.mockRejectedValue(new Error(SECRET));
    await cron();
    vi.clearAllMocks();
    h.query.mockResolvedValue({ text: 'answer', citedUrls: [] });
    expect(await cron()).toMatchObject({ scannedStores: 2, failedStores: 0 });
    expect(await readScanFailure('s1')).toBeNull();
    expect(h.sendAlert).not.toHaveBeenCalled();
  });
});
