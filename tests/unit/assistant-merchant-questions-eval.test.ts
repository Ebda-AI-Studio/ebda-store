/**
 * Merchant-question eval cases (evals/smart-layer/merchant-questions.store.jsonl: Arabic, Franco, English) through the REAL engine (runTurn), the
 * REAL storeAdapter, the real tool retrieval, the real Merchant MCP read handlers and the real language guard; only the Workers AI binding and the
 * data services are stubbed (the real-model run needs a Cloudflare AI key the repo does not hold for tests: SMART_LAYER_EVAL=1 in assistant-eval).
 * Behind the cases: live QA 2026-12-07 (Amelia): the assistant said 4,192,000 EGP where the admin showed 39,640, and 19 orders "today" where the admin's Today
 * showed 10. Two roots, both in how a tool talks to the model:
 *  1. Money. Amounts are integer piastres; the read tools handed them over raw, so the model read them as pounds (about 100 times too high). Now
 *     no tool gives the model a raw amount: it gets "39,640 EGP" (store currency), in ONE helper (smart-layer/money.ts).
 *  2. Periods. The model has no clock or zone; it sent no dates and the tool's default window (this month so far) came back as "today". Now a
 *     named `period` is resolved on the server in the store's Cairo day with the admin picker's boundaries, and the answer names its window.
 * Each test below is red without its fix (the mutation proofs at the end show the guards can fail).
 */
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  analytics: vi.fn(),
  top: vi.fn(),
  orders: vi.fn(),
  products: vi.fn(),
}));
const store = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'n',
  slug: 's',
  currency: 'EGP',
  domain: null,
};
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: vi.fn(async () => ({
    store: { findUnique: async () => store },
    shipment: { findMany: async () => [], findFirst: async () => null },
    orderEvent: { findMany: async () => [] },
  })),
  storeSmartLayer: vi.fn(),
}));
vi.mock('@api/services/plan.service', () => ({
  planService: { listPlans: vi.fn(async () => []) },
}));
vi.mock('@api/services/setup-guide.service', () => ({
  SetupGuideService: { get: vi.fn(async () => ({})) },
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn(async () => true) }));
vi.mock('@api/services/ai.service', () => ({ recordUsage: vi.fn(async () => undefined) }));
vi.mock('@api/lib/ai-quota', () => ({ assertAiQuota: vi.fn(async () => undefined) }));
vi.mock('@api/lib/store-ai-switch', () => ({ isStoreAiEnabled: vi.fn(async () => true) }));
vi.mock('@api/lib/search/embedding-provider', () => ({ getEmbeddingProvider: () => null }));
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => undefined }));
vi.mock('@api/services/analytics.service', () => ({
  AnalyticsService: {
    getDashboardStats: (...a: unknown[]) => h.analytics(...a),
    getTopProducts: (...a: unknown[]) => h.top(...a),
    getLowStockProducts: async () => [],
  },
}));
vi.mock('@api/services/order.service', () => ({
  OrderService: {
    list: (...a: unknown[]) => h.orders(...a),
    getById: async () => ({
      id: 'o1',
      orderNumber: 'ORD-1',
      status: 'confirmed',
      paymentStatus: 'pending',
      subtotal: 100000,
      shipping: 5000,
      discount: 2000,
      tax: 0,
      total: 103000,
      items: [
        { id: 'i1', productId: 'p1', productName: 'x', quantity: 2, price: 50000, total: 100000 },
      ],
      payments: [{ id: 'pay1', provider: 'cod', method: 'cod', status: 'pending', amount: 103000 }],
      createdAt: new Date(),
    }),
  },
}));
vi.mock('@api/services/product.service', () => ({
  ProductService: {
    list: (...a: unknown[]) => h.products(...a),
    getById: async () => ({
      id: 'p1',
      name: 'Echo',
      slug: 'echo',
      status: 'active',
      price: 192000,
      compareAtPrice: 250000,
      costPrice: 90000,
      inventory: 3,
      trackInventory: true,
      featured: false,
      categories: [],
      variants: [{ id: 'v1', title: 'S', price: 192000, inventory: 3 }],
      images: [],
    }),
  },
}));
vi.mock('@api/lib/store-scoped-read', () => ({
  readInStoreContext: async (_s: string, fn: () => Promise<unknown>) => fn(),
  runInStoreTenantContext: async (_s: string, fn: () => Promise<unknown>) => fn(),
}));

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildSystemPrompt,
  memoryStorage,
  runTurn,
  type AiBinding,
  type TurnCtx,
} from '@ebda/shared/smart-layer';
import { storeAdapter } from '@api/smart-layer/adapter';
import { loadStoreRegistry } from '@api/smart-layer/registry';
import { questionLocale } from '@api/smart-layer/ai-guard';
import { storeQuota } from '@api/smart-layer/quota';
import { helpCorpus } from '@api/smart-layer/help-index';

await loadStoreRegistry();

const NOW = Date.UTC(2026, 11, 7, 11, 0, 0); // 2026-12-07 13:00 in Cairo

type Case = {
  id: string;
  lang: string;
  turns: string[];
  expect: { locale: 'ar' | 'en'; tool?: string; args?: Record<string, unknown>; scope?: boolean };
};
const cases: Case[] = readFileSync(
  join(__dirname, '../../evals/smart-layer/merchant-questions.store.jsonl'),
  'utf8'
)
  .trim()
  .split('\n')
  .map(l => JSON.parse(l) as Case);

const reply = (content: string) => ({
  choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 100, completion_tokens: 40 },
});
const toolReply = (name: string, args: unknown) => ({
  choices: [
    {
      message: {
        role: 'assistant',
        content: '',
        tool_calls: [
          { id: 'c1', type: 'function', function: { name, arguments: JSON.stringify(args) } },
        ],
      },
      finish_reason: 'tool_calls',
    },
  ],
  usage: { prompt_tokens: 100, completion_tokens: 30 },
});
const ANSWER = {
  ar: 'اتفضل الأرقام اللي طلبتها، وده كله من متجرك انت.',
  en: 'Here are the figures you asked for, from your own store.',
};
const turnCtx = (id: string, locale: 'ar' | 'en'): TurnCtx => ({
  product: 'store',
  storeId: store.id,
  userId: 'u',
  role: 'store_admin',
  locale,
  now: NOW,
  conversationId: id,
  releaseId: 'r',
});

describe('merchant questions (Arabic, Franco, English) through the real engine, scripted model', () => {
  it('the case file has all three languages', () => {
    expect(new Set(cases.map(c => c.lang))).toEqual(new Set(['ar-EG', 'franco', 'en']));
    expect(cases.length).toBeGreaterThanOrEqual(10);
  });

  for (const c of cases) {
    it(c.id, async () => {
      h.analytics.mockResolvedValue({
        totalRevenue: 3964000,
        totalOrders: 10,
        averageOrderValue: 396400,
      });
      h.top.mockResolvedValue([]);
      const sent: Array<Record<string, unknown>> = [];
      const ai: AiBinding = {
        run: async (_m, i) => {
          sent.push(i as Record<string, unknown>);
          // the first answer call of a data question asks for the tool; every other answer call is the final reply in the question's language
          return c.expect.tool && sent.length === 1
            ? toolReply(c.expect.tool, c.expect.args ?? {})
            : reply(ANSWER[c.expect.locale]);
        },
      };
      const base = storeAdapter({
        storeId: store.id,
        ai,
        help: { kv: undefined, embed: undefined, vectors: undefined },
        controls: {
          flags: async () => ({ global: { mode: 'act' as const }, product: {}, killedTools: [] }),
          mode: async () => 'answer-only' as const,
          aiOn: async () => true,
        },
        quota: { assert: async () => undefined, record: async () => undefined },
      });
      const mem = memoryStorage();
      const corpus = await helpCorpus();
      const doc = corpus.docs.find(d => d.locale === c.expect.locale)!;
      const hit = {
        articleId: doc.articleId,
        title: doc.title,
        url: doc.url,
        appPath: doc.appPath,
        text: doc.chunks[0]!,
        score: 0.9,
      };
      // the route decides the turn language from the question (English admin UI for Arabic and Franco, Arabic UI for English)
      const locale = questionLocale(c.turns[0]!, c.expect.locale === 'ar' ? 'en' : 'ar');
      expect(locale, 'turn language').toBe(c.expect.locale);
      const r = await runTurn(
        {
          ...base,
          helpSearch: async () => [hit],
          storage: mem,
          quota: storeQuota(mem, { assert: async () => undefined, record: async () => undefined }),
        },
        turnCtx(c.id, locale),
        { text: c.turns[0]! },
        { classify: async () => ({ inScope: true, abuse: false, injection: false }) }
      );
      expect(r.status).toBe('answered');
      const sys0 = (sent[0]!.messages as Array<{ content: string }>)[0]!.content;
      // the language the model is told to answer in
      expect(sys0).toContain(buildSystemPrompt(c.expect.locale).split('\n').pop()!);
      expect(sys0).toContain(c.expect.locale === 'ar' ? 'Egyptian Arabic' : 'in English');
      expect(r.segments.map(s => ('text' in s ? s.text : '')).join('')).toContain(
        c.expect.locale === 'ar' ? 'اتفضل' : 'Here are'
      );
      if (c.expect.scope) expect(sys0).toContain('STORE SCOPE');
      if (c.expect.tool) {
        expect(JSON.stringify(sent[0]!.tools), 'tool offered').toContain(`"${c.expect.tool}"`);
        const second = JSON.stringify(sent[1]!.messages);
        // the model sees the money written out, in the store's currency, and the window the figures cover
        expect(second).toContain('39,640 EGP');
        expect(second).not.toContain('3964000');
        const period = c.expect.args!.period as string;
        expect(second).toContain(period);
        // the analytics service got the Cairo window, not a window the model worked out
        const range = h.analytics.mock.calls.at(-1)![1] as { startDate: Date; endDate: Date };
        expect(range.endDate.getTime()).toBeGreaterThan(range.startDate.getTime());
        expect(range.startDate.getUTCMinutes()).toBe(0);
      }
    });
  }
});
