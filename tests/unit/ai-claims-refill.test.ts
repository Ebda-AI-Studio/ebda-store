/**
 * TRUE-FACTS-1 clean-up of texts already stored: only AI-owned texts that break the check are cleared and refilled, per shop,
 * through the guarded writer; merchant text is never touched; a dry run only counts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const rowsByStore: Record<string, Array<Record<string, unknown>>> = {};
const faqsByStore: Record<string, Array<Record<string, unknown>>> = {};
const guardedWrite = vi.fn(
  async (_s: string, _p: string, _b: unknown, w: Record<string, unknown>) => ({
    written: Object.keys(w),
    stale: [],
  })
);
const faqDelete = vi.fn(async () => ({ count: 1 }));
const dbFor = (storeId: string) => ({
  product: { findMany: vi.fn(async () => rowsByStore[storeId] ?? []) },
  storeFaq: { findMany: vi.fn(async () => faqsByStore[storeId] ?? []) },
  shippingZone: { count: vi.fn(async () => 1) },
  shippingAreaRate: { findMany: vi.fn(async () => []) },
});
vi.mock('../../apps/api/src/lib/repo-factory', () => ({
  storeDb: async (id: string) => dbFor(id),
  storeWriter: async () => ({ storeFaq: { deleteMany: faqDelete } }),
}));
vi.mock('../../apps/api/src/services/ai-autofill.service', () => ({
  writeAiFieldsGuarded: (...a: unknown[]) =>
    guardedWrite(...(a as [string, string, unknown, Record<string, unknown>])),
  fillProductFields: vi.fn(async () => ({
    filled: 1,
    skipped: false,
    calls: 1,
    rateLimited: false,
    capped: false,
  })),
}));
vi.mock('../../apps/api/src/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  claimBreakingFields,
  claimsRefillMode,
  claimsRefillStore,
} from '../../apps/api/src/services/ai-claims-refill.service';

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
  ...over,
});

beforeEach(() => {
  for (const k of Object.keys(rowsByStore)) delete rowsByStore[k];
  for (const k of Object.keys(faqsByStore)) delete faqsByStore[k];
  guardedWrite.mockClear();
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
      cleared: 0,
      faqsRemoved: 0,
    });
    expect(guardedWrite).not.toHaveBeenCalled();
    expect(fill).not.toHaveBeenCalled();
    expect(faqDelete).not.toHaveBeenCalled();
  });
  it('off does nothing at all', async () => {
    rowsByStore.A = [product('p1')];
    const r = await claimsRefillStore('A', { mode: 'off' });
    expect(r.scanned).toBe(0);
    expect(guardedWrite).not.toHaveBeenCalled();
  });
  it('on clears only the offending AI fields of this shop, then refills through the guarded path', async () => {
    rowsByStore.A = [product('p1')];
    rowsByStore.B = [product('b1')];
    const fill = vi.fn(async () => ({
      filled: 2,
      skipped: false,
      calls: 1,
      rateLimited: false,
      capped: false,
    }));
    const r = await claimsRefillStore('A', { mode: 'on', fill: fill as never });
    expect(guardedWrite).toHaveBeenCalledTimes(1);
    const [store, pid, baseline, writes, opts] = guardedWrite.mock.calls[0] as unknown as [
      string,
      string,
      Record<string, string>,
      Record<string, string>,
      { overwrite: boolean },
    ];
    expect(store).toBe('A');
    expect(pid).toBe('p1');
    expect(writes).toEqual({ metaDescription: '', metaDescriptionAr: '' });
    expect(baseline.metaDescription).toMatch(/GCC/);
    expect(opts.overwrite).toBe(true);
    expect(fill).toHaveBeenCalledWith('A', 'p1', { op: 'sweep' });
    expect(r).toMatchObject({ cleared: 2, refilled: 2 });
  });
  it('is bounded per run', async () => {
    rowsByStore.A = [product('p1'), product('p2'), product('p3')];
    const fill = vi.fn(async () => ({
      filled: 0,
      skipped: false,
      calls: 0,
      rateLimited: false,
      capped: false,
    }));
    await claimsRefillStore('A', { mode: 'on', limit: 2, fill: fill as never });
    expect(guardedWrite).toHaveBeenCalledTimes(2);
  });
  it('removes only AI-drafted FAQs that break the check, never an edited one', async () => {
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
        answer: 'Visa and Cash on Delivery',
        answerAr: null,
      },
    ];
    await claimsRefillStore('A', { mode: 'on', fill: vi.fn() as never });
    const arg = (
      faqDelete.mock.calls[0] as unknown as [
        { where: { id: { in: string[] }; manuallyEdited: boolean } },
      ]
    )[0];
    expect(arg.where.id.in).toEqual(['f1']);
    expect(arg.where.manuallyEdited).toBe(false);
  });
});
