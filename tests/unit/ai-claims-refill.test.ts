/**
 * TRUE-FACTS-1 replacement of texts already stored: only AI-owned texts that break the check are replaced, per shop,
 * through the guarded writer, and never cleared first; merchant text is never touched; a dry run only counts.
 * The refill judges with the SAME context as the writers (a property below), so a second run changes nothing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const rowsByStore: Record<string, Array<Record<string, unknown>>> = {};
const faqsByStore: Record<string, Array<Record<string, unknown>>> = {};
const productQueries: Array<Record<string, unknown>> = [];
const faqUpdate = vi.fn(async () => ({ count: 1 }));
const faqDelete = vi.fn(async () => ({ count: 1 }));
const categories = [{ id: 'c1', name: 'Women Clothing', nameAr: 'ملابس حريمي' }];
const dbFor = (storeId: string) => ({
  store: {
    findUnique: vi.fn(async () => ({
      name: 'Nile Shop',
      nameAr: null,
      description: 'Egyptian shop',
    })),
  },
  category: { findMany: vi.fn(async () => categories) },
  product: {
    findMany: vi.fn(async (q: { where: { id?: { gt: string } }; take?: number }) => {
      productQueries.push(q as Record<string, unknown>);
      const all = rowsByStore[storeId] ?? [];
      const rows = q.where.id ? all.filter(r => String(r.id) > q.where.id!.gt) : all;
      return q.take ? rows.slice(0, q.take) : rows;
    }),
  },
  storeFaq: { findMany: vi.fn(async () => faqsByStore[storeId] ?? []) },
  paymentConfig: {
    findMany: vi.fn(async () => [{ provider: 'instapay', supportedMethods: null }]),
  },
  shippingZone: { count: vi.fn(async () => 1) },
  shippingAreaRate: { findMany: vi.fn(async () => []) },
});
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeDb: async (id: string) => dbFor(id),
  storeWriter: async () => ({ storeFaq: { updateMany: faqUpdate, deleteMany: faqDelete } }),
}));
const guardedWrite = vi.fn();
vi.mock('../../apps/api/src/services/ai-autofill.service', () => ({
  writeAiFieldsGuarded: (...a: unknown[]) => guardedWrite(...a),
  fillProductFields: vi.fn(),
}));
vi.mock('../../apps/api/src/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  claimBreakingFields,
  claimsRefillMode,
  claimsRefillStore,
} from '../../apps/api/src/services/ai-claims-refill.service';
import {
  findForbiddenClaims,
  seoClaimContext,
  searchTermsClaimContext,
  storeFaqClaimContext,
} from '../../apps/api/src/lib/ai/true-facts';

const ai = { metaTitle: 'ai', metaDescription: 'ai', metaDescriptionAr: 'ai' };
const product = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: 'Black Tee',
  nameAr: 'تيشيرت أسود',
  description: null,
  descriptionAr: null,
  metaTitle: 'Black Tee',
  metaTitleAr: null,
  metaDescription: 'Fast shipping across Egypt and the GCC',
  metaDescriptionAr: 'قطن فاخر',
  searchTerms: null,
  aiFieldSources: ai,
  categories: [],
  ...over,
});
const filled = (n: number) =>
  vi.fn(async () => ({ filled: n, skipped: false, calls: 1, rateLimited: false, capped: false }));

beforeEach(() => {
  for (const k of Object.keys(rowsByStore)) delete rowsByStore[k];
  for (const k of Object.keys(faqsByStore)) delete faqsByStore[k];
  productQueries.length = 0;
  guardedWrite.mockReset();
  faqUpdate.mockClear();
  faqDelete.mockClear();
});

describe('claimBreakingFields', () => {
  it('lists the AI-owned fields that break the check', () => {
    expect(claimBreakingFields(product('p1')).sort()).toEqual([
      'metaDescription',
      'metaDescriptionAr',
    ]);
  });
  it('never lists a merchant-owned or provenance-less text', () => {
    const r = product('p1', { aiFieldSources: { metaDescription: 'human' } });
    expect(claimBreakingFields(r)).toEqual([]);
  });
  it('cotton in the merchant description keeps the AI text', () => {
    const r = product('p1', {
      description: 'Cotton tee',
      metaDescription: 'A cotton tee',
      metaDescriptionAr: 'تيشيرت قطن',
    });
    expect(claimBreakingFields(r)).toEqual([]);
  });
});

describe('the refill judges with the writers context (property)', () => {
  const cases: Array<{ name: string; row: Record<string, unknown>; cats: string[] }> = [
    {
      name: 'women from a category name, in meta',
      row: product('p', {
        metaDescription: 'Stylish women tee',
        metaDescriptionAr: 'تيشيرت نسائي',
      }),
      cats: ['Women Clothing', 'ملابس حريمي'],
    },
    {
      name: 'women from a category name, in search words',
      row: product('p', {
        searchTerms: 'women tee, تيشيرت حريمي',
        aiFieldSources: { searchTerms: 'ai' },
        metaDescription: 'A tee',
        metaDescriptionAr: 'تيشيرت',
      }),
      cats: ['Women Clothing', 'ملابس حريمي'],
    },
    {
      name: 'the store name in meta',
      row: product('p', {
        metaTitle: 'Nile Shop black tee',
        metaDescription: 'A tee',
        metaDescriptionAr: 'تيشيرت',
      }),
      cats: [],
    },
  ];
  for (const c of cases) {
    it(`whatever the writer accepts is never flagged: ${c.name}`, () => {
      const src = {
        storeName: 'Nile Shop',
        name: c.row.name as string,
        nameAr: c.row.nameAr as string,
        categoryNames: c.cats,
      };
      const seo = seoClaimContext(src);
      const words = searchTermsClaimContext(src);
      const writerAccepts = ['metaTitle', 'metaDescription', 'metaDescriptionAr', 'searchTerms']
        .filter(f => typeof c.row[f] === 'string' && c.row[f])
        .every(
          f =>
            findForbiddenClaims(c.row[f] as string, f === 'searchTerms' ? words : seo).length === 0
        );
      expect(writerAccepts).toBe(true);
      expect(
        claimBreakingFields(c.row as never, { storeName: 'Nile Shop', categoryNames: c.cats })
      ).toEqual([]);
    });
  }
  it('a store FAQ naming the shop category, a product material and the payment ways passes', async () => {
    faqsByStore.A = [
      {
        id: 'f1',
        question: 'Do you sell women clothing?',
        questionAr: null,
        answer: 'Yes, see the Women Clothing category. We take InstaPay.',
        answerAr: null,
      },
    ];
    const r = await claimsRefillStore('A', { mode: 'dry', fill: filled(0) as never });
    expect(r.faqsWithClaims).toBe(0);
    // and the same context the writer builds
    const ctx = storeFaqClaimContext(
      { deliversIn: ['Egypt'] },
      { categoryNames: 'Women Clothing', paymentWays: 'InstaPay' }
    );
    expect(findForbiddenClaims('We take InstaPay for Women Clothing', ctx)).toEqual([]);
  });
  it('a second run right after the first changes nothing and makes no model call', async () => {
    rowsByStore.A = [
      product('p1', { metaDescription: 'A black tee', metaDescriptionAr: 'تيشيرت' }),
    ];
    const fill = filled(0);
    const r = await claimsRefillStore('A', { mode: 'on', fill: fill as never });
    expect(r).toMatchObject({ productsWithClaims: 0, refilled: 0, left: 0 });
    expect(fill).not.toHaveBeenCalled();
    expect(guardedWrite).not.toHaveBeenCalled();
  });
});

describe('claimsRefillMode', () => {
  it('is off unless set to dry or on', () => {
    expect(claimsRefillMode({})).toBe('off');
    expect(claimsRefillMode({ AI_CLAIMS_REFILL: 'x' })).toBe('off');
    expect(claimsRefillMode({ AI_CLAIMS_REFILL: 'dry' })).toBe('dry');
    expect(claimsRefillMode({ AI_CLAIMS_REFILL: 'on' })).toBe('on');
  });
});

describe('claimsRefillStore', () => {
  it('dry run counts and writes nothing', async () => {
    rowsByStore.A = [
      product('p1'),
      product('p2', { aiFieldSources: { metaDescription: 'human' } }),
    ];
    faqsByStore.A = [
      {
        id: 'f1',
        question: 'Do you ship to the GCC?',
        questionAr: null,
        answer: 'Yes',
        answerAr: null,
      },
    ];
    const fill = vi.fn();
    const r = await claimsRefillStore('A', { mode: 'dry', fill: fill as never });
    expect(r).toMatchObject({
      scanned: 2,
      productsWithClaims: 1,
      fieldsWithClaims: 2,
      faqsWithClaims: 1,
      refilled: 0,
      faqsHidden: 0,
    });
    expect(guardedWrite).not.toHaveBeenCalled();
    expect(fill).not.toHaveBeenCalled();
    expect(faqUpdate).not.toHaveBeenCalled();
  });
  it('off does nothing at all', async () => {
    rowsByStore.A = [product('p1')];
    const r = await claimsRefillStore('A', { mode: 'off' });
    expect(r.scanned).toBe(0);
  });
  it('never clears first: it asks the guarded writer for exactly the bad fields and writes nothing itself', async () => {
    rowsByStore.A = [product('p1')];
    rowsByStore.B = [product('b1')];
    const fill = filled(2);
    const r = await claimsRefillStore('A', { mode: 'on', fill: fill as never });
    expect(guardedWrite).not.toHaveBeenCalled();
    expect(fill).toHaveBeenCalledTimes(1);
    const [store, pid, o] = fill.mock.calls[0] as unknown as [
      string,
      string,
      { op: string; refreshStale: boolean; onlyFields: string[] },
    ];
    expect([store, pid]).toEqual(['A', 'p1']);
    expect(o).toEqual({
      op: 'sweep',
      refreshStale: true,
      onlyFields: expect.arrayContaining(['metaDescription', 'metaDescriptionAr']),
    });
    expect(r).toMatchObject({ refilled: 2, left: 0 });
  });
  it('no replacement (model down, quota, text still bad): the old text stays and is counted as left', async () => {
    rowsByStore.A = [product('p1'), product('p2')];
    const down = vi.fn(async () => {
      throw new Error('model down');
    });
    const r = await claimsRefillStore('A', { mode: 'on', fill: down as never });
    expect(r).toMatchObject({ refilled: 0, left: 4 });
    expect(guardedWrite).not.toHaveBeenCalled();
    const none = await claimsRefillStore('A', { mode: 'on', fill: filled(0) as never });
    expect(none).toMatchObject({ refilled: 0, left: 4 });
  });
  it('a capped run stops and leaves the rest', async () => {
    rowsByStore.A = [product('p1'), product('p2')];
    const capped = vi.fn(async () => ({
      filled: 0,
      skipped: false,
      calls: 0,
      rateLimited: false,
      capped: true,
    }));
    await claimsRefillStore('A', { mode: 'on', fill: capped as never });
    expect(capped).toHaveBeenCalledTimes(1);
  });
  it('is bounded per run, and the start rotates by day so stuck products do not starve the rest', async () => {
    rowsByStore.A = [product('p1'), product('p2'), product('p3')];
    const day = 86_400_000;
    const f1 = filled(0);
    await claimsRefillStore('A', { mode: 'on', limit: 2, fill: f1 as never, now: day * 3 });
    const f2 = filled(0);
    await claimsRefillStore('A', { mode: 'on', limit: 2, fill: f2 as never, now: day * 4 });
    expect(f1).toHaveBeenCalledTimes(2);
    const ids = (f: ReturnType<typeof filled>) =>
      f.mock.calls.map(c => (c as unknown as string[])[1]);
    expect(ids(f1)).not.toEqual(ids(f2));
  });
  it('hides only AI-drafted, unedited FAQs that break the check, and never deletes', async () => {
    faqsByStore.A = [
      {
        id: 'f1',
        question: 'Do you ship to the GCC?',
        questionAr: null,
        answer: 'Yes, fast shipping',
        answerAr: null,
      },
      {
        id: 'f2',
        question: 'Which payment methods?',
        questionAr: null,
        answer: 'InstaPay',
        answerAr: null,
      },
    ];
    const r = await claimsRefillStore('A', { mode: 'on', fill: vi.fn() as never });
    expect(faqDelete).not.toHaveBeenCalled();
    const arg = (
      faqUpdate.mock.calls[0] as unknown as [
        { where: { id: { in: string[] }; manuallyEdited: boolean }; data: { isActive: boolean } },
      ]
    )[0];
    expect(arg.where.id.in).toEqual(['f1']);
    expect(arg.where.manuallyEdited).toBe(false);
    expect(arg.data).toEqual({ isActive: false });
    expect(r.faqsHidden).toBe(1);
  });
  it('pages the product scan, dry mode too', async () => {
    rowsByStore.A = Array.from({ length: 450 }, (_, i) =>
      product(`p${String(i).padStart(4, '0')}`, { aiFieldSources: {} })
    );
    const r = await claimsRefillStore('A', { mode: 'dry', fill: vi.fn() as never });
    expect(r.scanned).toBe(450);
    expect(productQueries.filter(q => q.take === 200)).toHaveLength(3);
  });
});
