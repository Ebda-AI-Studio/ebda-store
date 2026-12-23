/**
 * Live 2026-12-07: an outside assistant read `"price": 10000, "currency": "EGP"` for a product of 100 EGP, and the AI summary on the insights
 * dashboard said "over 1.1 million" for EGP 11,320. Amounts are integer piastres; a model that gets one without its unit reads pounds.
 * The class is closed in two places, and both are guarded here:
 *  1. MCP tools (outside assistants): every amount in a result has `<field>_text` ("100.00 EGP") next to it; the number keeps its name.
 *  2. Prompts: business data goes in through `promptData`, which writes amounts as text and leaves an unknown amount out.
 * A new file that calls a model, or a new amount field in an MCP tool, fails here until it is classified.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { mcpSdk } from '../helpers/mcp-sdk';

const h = vi.hoisted(() => ({
  prompt: '',
  segments: [] as unknown[],
  cohorts: [] as unknown[],
}));
vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/middleware/security', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  currentStoreId: () => 's1',
  runInStoreScope: (_s: string, fn: () => unknown) => fn(),
  withStore: (_s: string, fn: (tx: unknown) => unknown) =>
    fn({
      store: {
        findUnique: async () => ({ aiNarrationEnabled: true, name: 'Amelia', currency: 'EGP' }),
      },
    }),
}));
vi.mock('@api/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  storeDb: async () => ({
    customerRfmSnapshot: { groupBy: async () => h.segments, findMany: async () => [] },
    customerCohortSnapshot: { findMany: async () => h.cohorts },
  }),
}));
vi.mock('@api/services/accounting/gemini-ai.service', () => ({
  callGemini: async (o: { prompt: string }) => {
    h.prompt = o.prompt;
    return { en: 'x', ar: 'x' };
  },
}));
const product = {
  id: 'p1',
  name: 'Ring',
  price: 10000,
  inStock: true,
  variants: [{ id: 'v1', name: 'Large', price: 12050 }],
  images: [],
};
vi.mock('@api/services/product.service', () => ({
  ProductService: {
    listPublic: async () => ({ products: [product] }),
    getPublicById: async () => product,
  },
}));
vi.mock('@api/services/cart.service', () => ({
  CartService: {
    view: async () => ({
      items: [
        {
          id: 'i1',
          productId: 'p1',
          quantity: 2,
          unitPrice: 12050,
          priceChanged: true,
          previousUnitPrice: 12000,
          product: { name: 'Ring' },
        },
      ],
      bundles: [
        { id: 'b', bundleId: 'b1', name: 'Box', quantity: 1, unitPrice: 5000, total: 5000 },
      ],
      subtotal: 29100,
    }),
  },
}));
vi.mock('@api/services/order.service', () => ({
  OrderService: {
    getById: async () => ({ id: 'o1', orderNumber: 'ORD-1', total: 18000, currency: 'EGP' }),
  },
}));

import { buildStoreMcpServer } from '@api/mcp/store-mcp-server';
import { generateInsightNarration } from '@api/services/accounting/insights-narration.service';
import { buildGeminiPrompt } from '@api/services/accounting/deadstock-scan.service';
import { anomalyFigure } from '@api/services/accounting/profit-anomaly.service';
import { couponValueText, findRawMoney, promptData, withMoneyText } from '@api/smart-layer/money';

/** Fields whose name looks like an amount but that hold text; `value` (coupon) has its own value_text written by the tool. */
const TEXT_FIELDS = new Set([
  'value',
  'value_text',
  'value_ar',
  'extraAmountNote',
  'shippingAddress',
]);
const ROOT = join(__dirname, '../..');
const API = join(ROOT, 'apps/api/src');
const store = { id: 's1', name: 'A', slug: 'shop-a', currency: 'EGP', domain: null };
type Handler = (a: unknown, extra: unknown) => Promise<{ content: { text: string }[] }>;
const call = async (name: string, args: unknown) => {
  const tools = (
    buildStoreMcpServer(mcpSdk, store as never) as unknown as {
      _registeredTools: Record<string, { handler: Handler }>;
    }
  )._registeredTools;
  return JSON.parse((await tools[name]!.handler(args, {})).content[0]!.text);
};

describe('outside assistants: no amount without its unit next to it', () => {
  it('get_product, the live case: 10000 piastres is written as 100.00 EGP', async () => {
    const out = await call('get_product', { productId: 'p1' });
    expect(out).toMatchObject({ price: 10000, price_text: '100.00 EGP' });
    expect(out.variants[0]).toMatchObject({ price: 12050, price_text: '120.50 EGP' });
    expect(out.amount_units).toMatchObject({ unit: 'minor', factor: 100, currency: 'EGP' });
    expect(out.amount_units.example).toBe('10000 = 100.00 EGP');
  });

  it.each([
    ['search_products', { query: 'ring' }],
    ['get_product', { productId: 'p1' }],
    ['view_cart', { cartId: 'c1' }],
    ['get_order_status', { orderId: 'o1' }],
  ])('%s carries no bare amount', async (name, args) => {
    expect(findRawMoney(await call(name, args))).toEqual([]);
  });

  it('every amount field a tool file writes is known to the helper', () => {
    const dir = join(API, 'mcp/tools');
    const bare: string[] = [];
    for (const f of readdirSync(dir).filter(x => x.endsWith('.tools.ts')))
      for (const m of readFileSync(join(dir, f), 'utf8').matchAll(/^\s+(\w+): (?!z\.|true,)/gm))
        if (!TEXT_FIELDS.has(m[1]!) && findRawMoney(withMoneyText({ [m[1]!]: 100 })).length)
          bare.push(`${f}: ${m[1]}`);
    expect(bare).toEqual([]);
  });

  it('a coupon value says whether it is a percent or an amount', () => {
    expect(couponValueText({ type: 'percentage', value: 10 }, 'EGP')).toBe('10%');
    expect(couponValueText({ type: 'fixed', value: 5000 }, 'EGP')).toBe('50.00 EGP off');
    expect(couponValueText({ type: 'free_shipping', value: 0 }, 'EGP')).toBe('free shipping');
  });
});

describe('prompts: no raw piastres', () => {
  it('the segment summary, the live case: 1,132,000 piastres is 11,320 EGP', async () => {
    h.segments = [{ segment: 'champions', _count: { id: 4 }, _sum: { monetaryFils: 1132000 } }];
    await generateInsightNarration('11111111-1111-4111-8111-111111111111', 'segment');
    expect(h.prompt).toContain('"revenue":"11,320 EGP"');
    expect(h.prompt).toContain('"count":4');
    expect(h.prompt).not.toContain('1132000');
  });

  it('a cohort size stays a number of customers', async () => {
    const row = { cohortMonth: '2026-08', customersActive: 3, customersTotal: 20 };
    h.cohorts = [row, row];
    await generateInsightNarration('11111111-1111-4111-8111-111111111111', 'cohort');
    expect(h.prompt).toContain('"cohortSize":20');
  });

  it('dead stock: value and cost', () => {
    const p = buildGeminiPrompt(
      [{ productId: 'p', name: 'n', stockValueFils: 750000, costPrice: 25000 }] as never,
      'EGP'
    );
    expect(p).toContain('"stockValue":"7,500 EGP"');
    expect(p).toContain('"costPrice":"250 EGP"');
  });

  it('profit anomaly: only revenue is money', () => {
    expect(anomalyFigure('revenue_drop', 1132000, 'EGP')).toBe('11,320 EGP');
    expect(anomalyFigure('margin_drop', 0.315, 'EGP')).toBe('31.5%');
    expect(anomalyFigure('refund_spike', 4, 'EGP')).toBe('4 refunds');
    expect(anomalyFigure('cost_spike', 60, 'EGP')).toBe('60 stock units moved');
  });

  it('an amount the helper does not know is left out, never passed on raw', () => {
    expect(promptData({ depositAmount: 5000, total: 5000, count: 5 })).toBe(
      '{"total":"50 EGP","count":5}'
    );
  });
});

/** Every file that calls a model directly, and why its input carries no raw amount. A new one fails until it is read and added. */
const MODEL_CALLERS: Record<string, string> = {
  'lib/ai/eval/judge.ts': 'eval harness: fixtures, no store data',
  'lib/ai/gemini-keys.ts': 'key rotation wrapper, builds no prompt',
  'lib/ai/product-alt-text-generator.ts': 'image and name',
  'lib/ai/product-category-suggester.ts': 'names and text',
  'lib/ai/product-excerpt-generator.ts': 'names and text',
  'lib/ai/product-faq-generator.ts': 'names and text',
  'lib/ai/product-meta-aeo-generator.ts': 'names and text',
  'lib/ai/product-search-terms-generator.ts': 'names and text, prices forbidden in the output',
  'lib/ai/product-tag-suggester.ts': 'names and text',
  'lib/ai/review-tools.ts': 'review text',
  'lib/catalogue/gemini-vision-extractor.ts': 'reads a picture',
  'lib/inngest/functions/bulk-ai-aeo.ts': 'names and text',
  'lib/inngest/functions/bulk-ai-geo.ts': 'names and links',
  'lib/inngest/functions/bulk-ai-recommendations.ts': 'names, categories and order counts',
  'services/accounting/deadstock-scan.service.ts': 'promptData',
  'services/accounting/expense-ocr.service.ts': 'reads a picture',
  'services/accounting/gemini-ai.service.ts': 'the shared call, builds no prompt',
  'services/accounting/insights-narration.service.ts': 'promptData',
  'services/accounting/profit-anomaly.service.ts': 'promptData',
  'services/accounting/reorder-scan.service.ts': 'promptData',
  'services/ai.service.ts': 'names, text and page content',
  'services/answer-engine/gemini.provider.ts': 'a search question',
};
const files = (d: string): string[] =>
  readdirSync(d, { withFileTypes: true }).flatMap(e =>
    e.isDirectory()
      ? e.name === '__tests__'
        ? []
        : files(join(d, e.name))
      : /(?<!\.test)\.ts$/.test(e.name)
        ? [join(d, e.name)]
        : []
  );
const CALLS = /generateContent\(|\bcallGemini(Batch)?[<(]|\.generateContent\b/;
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');

describe('every model call is classified', () => {
  const callers = files(API)
    .map(f => ({ f: relative(API, f), src: code(readFileSync(f, 'utf8')) }))
    .filter(x => CALLS.test(x.src));

  it('the list is the real one', () => {
    expect(callers.map(c => c.f).sort()).toEqual(Object.keys(MODEL_CALLERS).sort());
  });

  it('store figures are never put in a prompt with JSON.stringify, and no amount is put in as a bare number', () => {
    const bad: string[] = [];
    for (const { f, src } of callers) {
      if (MODEL_CALLERS[f] === 'promptData' && /\$\{JSON\.stringify\(/.test(src)) bad.push(f);
      for (const m of src.matchAll(
        /\$\{[^}]*\.(\w*(?:[pP]rice|[aA]mount|Fils|Minor|[rR]evenue))\b[^}]*\}/g
      ))
        if (!/[mM]oneyText\(|^\$\{promptData\(/.test(m[0])) bad.push(`${f}: ${m[0]}`);
    }
    expect(bad).toEqual([]);
  });
});
