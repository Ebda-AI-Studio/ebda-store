/**
 * The normal path of a PRICE CHANGE, end to end through the REAL engine (runTurn, the engine's own history, tool selection, trust marks and confirm), the
 * REAL storeAdapter with its real find_product and product_update_fields, in Arabic, Franco and English. Only the model (scripted: the calls a good model
 * makes) and the product data are stubbed.
 *   1. "make the plain ring 650" -> find_product -> card -> confirm presses -> the price is written once.
 *   2. two products fit -> "which one?" -> the merchant answers «الأول» / "the first one" -> card -> confirm.
 *   3. the same two flows after the merchant first asked about today's orders (a store-data read earlier in the chat).
 * A turn must never come back `strict` on this path: strict would remove the change tools and the flow would stop at a sentence.
 */
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/v3';

const STORE_ID = '11111111-1111-4111-8111-111111111111';
const NOW = Date.UTC(2026, 11, 7, 11, 0, 0);

const m = vi.hoisted(() => ({
  db: new Map<string, Record<string, unknown>>(),
  update: vi.fn(),
}));
vi.mock(
  '../../apps/api/src/smart-layer/identity-reads',
  () => import('../helpers/assistant-identity-reads')
);
vi.mock('@api/lib/definer', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/lib/definer')>()),
  insertAuditLog: vi.fn(async () => undefined),
}));
vi.mock('@api/middleware/security', async importOriginal => ({
  ...(await importOriginal<typeof import('@api/middleware/security')>()),
  auditLog: vi.fn(async () => undefined),
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: vi.fn(async () => ({ store: { findUnique: async () => null } })),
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
vi.mock('@api/lib/store-scoped-read', () => ({
  readInStoreContext: async (_s: string, fn: () => Promise<unknown>) => fn(),
  runInStoreTenantContext: async (_s: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock('@api/services/feature.service', () => ({
  featureService: { isFeatureEnabled: vi.fn(async () => true) },
}));
vi.mock('@api/services/product.service', async importOriginal => {
  const actual = await importOriginal<typeof import('@api/services/product.service')>();
  return {
    ...actual,
    ProductService: {
      ...actual.ProductService,
      getById: async (_s: string, id: string) => {
        const p = m.db.get(id);
        if (!p) throw Object.assign(new Error('not found'), { statusCode: 404 });
        return p;
      },
      update: m.update,
    },
  };
});
vi.mock('@api/routes/product.routes', () => ({
  updateProductSchema: z.object({}).passthrough(),
  createProductSchemaChecked: z.object({}).passthrough(),
}));

import {
  confirmApproval,
  memoryStorage,
  runTurn,
  type AiBinding,
  type TurnCtx,
} from '@ebda/shared/smart-layer';
import { storeAdapter } from '@api/smart-layer/adapter';
import { loadStoreRegistry } from '@api/smart-layer/registry';
import { storeQuota } from '@api/smart-layer/quota';

await loadStoreRegistry();

const P = (id: string, name: string, nameAr: string, price: number) => ({
  id,
  name,
  nameAr,
  price,
  compareAtPrice: null,
  discountType: null,
  discountValue: null,
  status: 'active',
  images: [{ url: `https://cdn.example/${id}.jpg` }],
  variants: [],
});
const CATALOG = [
  P('p-plain', 'Plain ring', 'خاتم سادة', 60000),
  P('p-gold', 'Plain ring gold', 'خاتم سادة دهب', 90000),
  P('p-chain', 'Silver chain', 'سلسلة فضة', 45000),
];
const search = async (_s: string, q: string) => {
  const words = q.toLowerCase().split(/\s+/);
  const hits = CATALOG.filter(p =>
    words.every(w => `${p.name} ${p.nameAr}`.toLowerCase().includes(w))
  );
  return { products: hits, total: hits.length };
};

const usage = { prompt_tokens: 100, completion_tokens: 40 };
const text = (content: string) => ({
  choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
  usage,
});
const tool = (name: string, args: unknown) => ({
  choices: [
    {
      message: {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: `c-${name}`,
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          },
        ],
      },
      finish_reason: 'tool_calls',
    },
  ],
  usage,
});
type Step = (offered: string[], toolResult: string | undefined) => unknown;

function chat(locale: 'ar' | 'en') {
  const mem = memoryStorage();
  const conversationId = `flow-${Math.random().toString(36).slice(2)}`;
  const approvals: Array<{ approvalId: string; token: string }> = [];
  let script: Step[] = [];
  let at = 0;
  const offeredByCall: string[][] = [];
  const ai: AiBinding = {
    run: async (_m, i) => {
      const body = i as {
        tools?: Array<{ function?: { name: string }; name?: string }>;
        messages: Array<{ role: string; content: string }>;
      };
      const offered = (body.tools ?? []).map(t => t.function?.name ?? t.name ?? '');
      offeredByCall.push(offered);
      const lastTool = [...body.messages].reverse().find(x => x.role === 'tool')?.content;
      const s = script[at++];
      if (!s) throw new Error('no scripted model step');
      return s(offered, lastTool) as never;
    },
  };
  const base = storeAdapter({
    storeId: STORE_ID,
    ai,
    checkRef: async (_s: string, r: { id: string }) => m.db.has(r.id),
    help: { kv: undefined, embed: undefined, vectors: undefined },
    tools: {
      findProducts: search,
      read: (async (_c: unknown, name: string) =>
        name === 'admin_list_orders'
          ? { orders: [], pagination: { total: 3 } }
          : { stats: { totalOrders: 3 } }) as never,
    },
    controls: {
      flags: async () => ({ global: { mode: 'act' as const }, product: {}, killedTools: [] }),
      mode: async () => 'act' as const,
      aiOn: async () => true,
    },
    quota: { assert: async () => undefined, record: async () => undefined },
  });
  const adapter = {
    ...base,
    storage: mem,
    quota: storeQuota(mem, { assert: async () => undefined, record: async () => undefined }),
  };
  const ctx: TurnCtx = {
    product: 'store',
    storeId: STORE_ID,
    userId: 'u1',
    role: 'store_admin',
    locale,
    now: NOW,
    conversationId,
    releaseId: 'r',
  };
  return {
    offeredByCall,
    async say(message: string, steps: Step[]) {
      script = steps;
      at = 0;
      const r = await runTurn(
        adapter as never,
        ctx,
        { text: message },
        {
          classify: async () => ({ inScope: true, abuse: false, injection: false }),
          onApprovalToken: t => approvals.push(t),
        }
      );
      return r;
    },
    async confirmLast() {
      const t = approvals[approvals.length - 1]!;
      return confirmApproval(adapter as never, ctx, t.approvalId, t.token);
    },
  };
}

const OFFERS_CHANGE = (o: string[]) => {
  expect(o).toContain('find_product');
  expect(o).toContain('product_update_fields');
};
const rowsOf = (r: {
  previews: Array<{ rows: Array<{ label: { en: string }; after?: unknown }> }>;
}) => r.previews[0]!.rows;

/** one clear name: find -> change -> card -> confirm */
const single = (query: string, alternatives?: string[]): Step[] => [
  () => tool('find_product', { query, ...(alternatives ? { alternatives } : {}) }),
  () => tool('product_update_fields', { productId: 'p-plain', price: '650' }),
  () => text('card'),
];

describe.each([
  ['Arabic', 'ar' as const, 'خلي الخاتم السادة ب 650 جنيه', single('خاتم سادة')],
  [
    'Franco',
    'ar' as const,
    'khali el khatem el sada b 650',
    single('khatem sada', ['خاتم سادة', 'plain ring']),
  ],
  ['English', 'en' as const, 'make the plain ring 650', single('plain ring')],
])('%s: one product, name to confirm', (_n, locale, ask, steps) => {
  it('prepares the card with the right product and price, then writes once on confirm', async () => {
    m.update.mockClear();
    m.db.clear();
    for (const p of CATALOG) m.db.set(p.id, { ...p });
    const c = chat(locale);
    const r = await c.say(ask, [
      ...steps.slice(0, 2).map((s, i) =>
        i === 0
          ? (o: string[], t: string | undefined) => {
              OFFERS_CHANGE(o);
              return s(o, t);
            }
          : s
      ),
      steps[2]!,
    ]);
    expect(r.strict).toBe(false);
    expect(r.previews).toHaveLength(1);
    expect(r.previews[0]!.policy).toBe('confirm');
    expect(rowsOf(r).some(x => String(x.after).includes('650'))).toBe(true);
    expect(m.update).not.toHaveBeenCalled(); // a card alone writes nothing
    const done = await c.confirmLast();
    expect(done.status).toBe('applied');
    expect(m.update).toHaveBeenCalledTimes(1);
    expect(m.update.mock.calls[0]![1]).toBe('p-plain');
    expect(m.update.mock.calls[0]![2]).toMatchObject({ price: 65000 });
  });
});

describe.each([
  ['Arabic', 'ar' as const, 'عايز أغير سعر الخاتم', 'خاتم', 'الأول'],
  ['English', 'en' as const, 'change the price of the ring', 'ring', 'the first one'],
  ['Franco', 'ar' as const, 'ghayar se3r el khatem', 'khatem ring', 'el awel'],
])('%s: two products fit, which one, the pick, card, confirm', (_n, locale, ask, _q, pick) => {
  for (const beforeOrders of [false, true]) {
    it(`${beforeOrders ? 'after a question about today’s orders' : 'in a fresh chat'}`, async () => {
      m.update.mockClear();
      m.db.clear();
      for (const p of CATALOG) m.db.set(p.id, { ...p });
      const c = chat(locale);
      if (beforeOrders) {
        const o = await c.say(locale === 'ar' ? 'كام طلب النهارده' : 'how many orders today', [
          () => tool('list_orders', { period: 'today' }),
          () => text(locale === 'ar' ? 'عندك ٣ طلبات النهارده.' : 'You have 3 orders today.'),
        ]);
        expect(o.strict).toBe(false);
      }
      const ask1 = await c.say(ask, [
        () => tool('find_product', { query: 'plain' }),
        () =>
          text(
            locale === 'ar'
              ? 'عندك خاتم سادة وخاتم سادة دهب. تقصد انهي واحد؟'
              : 'You have Plain ring and Plain ring gold. Which one?'
          ),
      ]);
      expect(ask1.previews).toEqual([]);
      expect(ask1.strict).toBe(false);
      // the pick: no change word in the message, yet the change tools are offered because the find tool pairs with them
      const r = await c.say(pick, [
        (o, t) => {
          OFFERS_CHANGE(o);
          return tool('find_product', { query: 'plain ring' });
        },
        () => tool('product_update_fields', { productId: 'p-plain', price: '650' }),
        () => text('card'),
      ]);
      expect(r.strict).toBe(false);
      expect(r.previews).toHaveLength(1);
      expect(m.update).not.toHaveBeenCalled();
      expect((await c.confirmLast()).status).toBe('applied');
      expect(m.update.mock.calls[0]![2]).toMatchObject({ price: 65000 });
    });
  }
});
