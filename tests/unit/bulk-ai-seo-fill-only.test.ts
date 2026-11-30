/**
 * Register row 29 (AI features): the bulk SEO sweep fills EMPTY fields only and never overwrites merchant text,
 * with or without `force`. Per-field: a product with a merchant title and an empty description keeps the title.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../apps/api/src/lib/logger', () => ({
  default: { warn: vi.fn(), debug: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock('../../apps/api/src/lib/ai-quota', () => ({ isAiQuotaCapError: () => false }));
vi.mock('../../apps/api/src/lib/inngest/ai-retry', () => ({
  callWithRetry: (fn: () => unknown) => fn(),
}));
vi.mock('../../apps/api/src/lib/public-cache', () => ({
  invalidateStoreProductCaches: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../apps/api/src/services/store.service', () => ({
  bustStoreCachesById: vi.fn().mockResolvedValue(undefined),
}));

const mockSuggestSeo = vi.fn();
vi.mock('../../apps/api/src/services/ai.service', () => ({
  AIService: { suggestSeo: (...a: unknown[]) => mockSuggestSeo(...a) },
}));

const m = vi.hoisted(() => ({
  storeFind: vi.fn(),
  catFindMany: vi.fn(),
  prodFindMany: vi.fn(),
  prodFind: vi.fn(),
  proc: vi.fn(),
  jobFind: vi.fn(),
  jobUpdate: vi.fn(),
}));
vi.mock('@ebda/database', () => ({
  runInStoreScope: (_s: string, fn: () => unknown) => fn(),
  hasTenantContext: () => false,
  runInTenantContext: (_s: string, fn: () => unknown) => fn(),
  prisma: {},
}));
// The sweep reads through `storeDb` and writes through `storeWriter` (issue #620, Ruling NEVER-OVERWRITE-1): a product's SEO is written by
// the guarded `guardedAiWrite` procedure on the store's DO, in ONE transaction, with `fillOnly` and the baseline the job read. The
// writer here records exactly what that procedure is asked to write.
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeDb: async () => ({
    store: { findUnique: m.storeFind },
    category: { findMany: m.catFindMany },
    product: { findMany: m.prodFindMany, findUnique: m.prodFind },
    bulkAiJob: { findUnique: m.jobFind },
  }),
  storeRepo: async () => ({ backend: 'do' }),
  storeCompareAndSet: vi.fn(),
  storeWriter: async () => ({
    bulkAiJob: { update: m.jobUpdate },
    $proc: (name: string, args: Record<string, unknown>) => ({ name, args }),
    $transaction: async (ops: Array<{ name: string; args: Record<string, unknown> }>) => {
      const out: unknown[] = [];
      for (const op of ops) {
        m.proc(op.name, op.args);
        out.push({
          found: true,
          written: Object.keys((op.args.writes as Record<string, unknown>) ?? {}),
          stale: [],
          categoryCount: 0,
        });
      }
      return out;
    },
  }),
}));
vi.mock('../../apps/api/src/lib/search/reindex', () => ({
  requestStoreReindex: vi.fn().mockResolvedValue(undefined),
  touchesEmbedDoc: () => false,
}));

let handler: (a: {
  event: { data: unknown };
  step: { run: (id: string, fn: () => unknown) => Promise<unknown> };
}) => Promise<void>;
vi.mock('../../apps/api/src/lib/inngest/client', () => ({
  inngest: {
    createFunction: (_c: unknown, h: typeof handler) => {
      handler = h;
      return { id: 'bulk-ai-seo' };
    },
  },
}));

const SUGGESTION = {
  title: 'AI title',
  titleAr: 'AI عنوان',
  description: 'AI description',
  descriptionAr: 'AI وصف',
};

beforeEach(async () => {
  vi.resetModules();
  process.env.AI_BULK_THROTTLE_MS = '0';
  Object.values(m).forEach(f => f.mockReset());
  mockSuggestSeo.mockReset().mockResolvedValue({ suggestion: SUGGESTION });
  m.storeFind.mockResolvedValue({ id: 'store-1', name: 'S', nameAr: null });
  m.catFindMany.mockResolvedValue([]);
  m.jobFind.mockResolvedValue({ status: 'running' });
  m.jobUpdate.mockResolvedValue({});
  await import('../../apps/api/src/lib/inngest/functions/bulk-ai-seo.js');
});

async function run(force: boolean) {
  const step = { run: (_id: string, fn: () => unknown) => Promise.resolve(fn()) };
  await handler({ event: { data: { jobId: 'j1', storeId: 'store-1', force } }, step });
}

const product = (over: Record<string, unknown>) => ({
  id: 'p1',
  name: 'P',
  nameAr: null,
  description: 'd',
  descriptionAr: null,
  metaTitle: null,
  metaTitleAr: null,
  metaDescription: null,
  metaDescriptionAr: null,
  categories: [],
  ...over,
});

// the store row is also a work item: give it complete SEO so only the product is under test
beforeEach(() => {
  m.storeFind.mockResolvedValue({
    id: 'store-1',
    name: 'S',
    nameAr: null,
    description: null,
    descriptionAr: null,
    metaTitle: 'x',
    metaTitleAr: 'x',
    metaDescription: 'x',
    metaDescriptionAr: 'x',
  });
});

describe.each([false, true])('bulk-ai-seo product write (force=%s)', force => {
  it('writes ONLY the empty fields (guarded, fill-only) and never touches the merchant text', async () => {
    m.prodFindMany.mockResolvedValue([{ id: 'p1' }]);
    m.prodFind.mockResolvedValue(
      product({ metaTitle: '  Merchant title  ', metaDescriptionAr: 'وصف التاجر' })
    );
    await run(force);
    expect(m.proc).toHaveBeenCalledTimes(1);
    const [name, args] = m.proc.mock.calls[0] as [string, Record<string, any>];
    expect(name).toBe('guardedAiWrite');
    // fill-only even under `force`: the merchant's own fields are not even offered to the writer
    expect(args.fillOnly).toBe(true);
    expect(args.writes).toEqual({
      metaTitleAr: SUGGESTION.titleAr,
      metaDescription: SUGGESTION.description,
    });
    // the baseline is what the job read, byte for byte: the write only lands while the column still holds it (a merchant edit during the AI wait wins)
    expect(args.baseline).toMatchObject({
      metaTitleAr: null,
      metaDescription: null,
    });
  });
});

describe('bulk-ai-seo skip rule', () => {
  it('without force, a product with all four fields filled is skipped (no AI call, no write)', async () => {
    m.prodFindMany.mockResolvedValue([{ id: 'p1' }]);
    m.prodFind.mockResolvedValue(
      product({ metaTitle: 'a', metaTitleAr: 'b', metaDescription: 'c', metaDescriptionAr: 'd' })
    );
    await run(false);
    expect(mockSuggestSeo).not.toHaveBeenCalled();
    expect(m.proc).not.toHaveBeenCalled();
  });

  it('with force, a fully filled product is re-sent to the AI but every merchant field is still kept', async () => {
    m.prodFindMany.mockResolvedValue([{ id: 'p1' }]);
    m.prodFind.mockResolvedValue(
      product({ metaTitle: 'a', metaTitleAr: 'b', metaDescription: 'c', metaDescriptionAr: 'd' })
    );
    await run(true);
    // every field is the merchant's: the AI is asked (force re-sends it) but NOTHING is written
    expect(mockSuggestSeo).toHaveBeenCalled();
    expect(m.proc).not.toHaveBeenCalled();
  });
});
