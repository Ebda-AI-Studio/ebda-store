/**
 * The Arabic "empty answer" defect (live 2026-12-01, QA store Amelia), through the REAL engine (runTurn), the REAL storeAdapter and the vendored
 * WorkersAiProvider; only the Workers AI binding is stubbed. The adapter must hand the engine a binding that sets an explicit reasoning effort and a
 * real token cap, retries an empty reply once with a CHANGED request, and never renders an empty reply as an answer (engine rule 31).
 * The same guard on workerd: apps/api/workers-do/assistant-ai-guard.test.ts (the whole adapter graph does not load in that lane).
 */
import { describe, expect, it, vi } from 'vitest';
import {
  MSG,
  memoryStorage,
  runTurn,
  type AiBinding,
  type TurnCtx,
} from '@ebda/shared/smart-layer';

vi.mock('@api/lib/repo-factory', () => ({ storeDb: vi.fn(), storeSmartLayer: vi.fn() }));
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

import { storeAdapter } from '@api/smart-layer/adapter';
import { loadStoreRegistry } from '@api/smart-layer/registry';

await loadStoreRegistry(); // the registry is its own Worker module: the sync adapter reads it only after it was loaded
import { storeQuota } from '@api/smart-layer/quota';
import { helpCorpus } from '@api/smart-layer/help-index';

type Sent = Record<string, unknown>;
const usage = (completion: number) => ({ prompt_tokens: 100, completion_tokens: completion });
const emptyReply = (cap: number) => ({
  choices: [{ message: { role: 'assistant', content: '' }, finish_reason: 'length' }],
  usage: usage(cap),
});
const textReply = (content: string) => ({
  choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
  usage: usage(40),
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
  usage: usage(30),
});
/** GLM-5.3 on Workers AI: reasoning effort unset (= max) spends the whole token cap thinking: no content, no tool call. */
const thinksTooMuch = (i: Sent): boolean =>
  i.reasoning_effort === undefined || i.reasoning_effort === 'max';

const S = '11111111-1111-4111-8111-111111111111';
const ctx = (conversationId: string): TurnCtx => ({
  product: 'store',
  storeId: S,
  userId: 'u',
  role: 'store_admin',
  locale: 'ar',
  now: 1_800_000_000_000,
  conversationId,
  releaseId: 'r',
});
const offStore = {
  flags: async () => ({ global: { mode: 'act' as const }, product: {}, killedTools: [] }),
  mode: async () => 'answer-only' as const,
  aiOn: async () => true,
};
const classify = async () => ({ inScope: true, abuse: false, injection: false });

async function engine(
  ai: AiBinding,
  read?: (...a: unknown[]) => Promise<unknown>,
  deliveryRates?: (storeId: string) => Promise<never[]>
) {
  const corpus = await helpCorpus();
  const doc = corpus.docs.find(d => d.locale === 'ar')!;
  const hit = {
    articleId: doc.articleId,
    title: doc.title,
    url: doc.url,
    appPath: doc.appPath,
    text: doc.chunks[0]!,
    score: 0.9,
  };
  const base = storeAdapter({
    storeId: S,
    ai,
    help: { kv: undefined, embed: undefined, vectors: undefined },
    controls: offStore,
    quota: { assert: async () => undefined, record: async () => undefined },
    ...(read || deliveryRates
      ? {
          tools: {
            ...(read ? { read: read as never } : {}),
            ...(deliveryRates ? { deliveryRates: deliveryRates as never } : {}),
          },
        }
      : {}),
  });
  const mem = memoryStorage();
  return {
    ...base,
    helpSearch: async () => [hit],
    storage: mem,
    quota: storeQuota(mem, { assert: async () => undefined, record: async () => undefined }),
  };
}
const plain = (r: Awaited<ReturnType<typeof runTurn>>) =>
  r.segments.map(s => ('text' in s ? s.text : '')).join('');

describe('assistant (storeAdapter + runTurn): Arabic questions are answered, an empty reply is a failure', () => {
  it('(a) an Arabic question: every request to the model carries an explicit reasoning effort and a real cap, and the Arabic answer comes back', async () => {
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        return thinksTooMuch(i)
          ? emptyReply(i.max_tokens as number)
          : textReply('تقدر تضيف منتج جديد من صفحة المنتجات.');
      },
    };
    const r = await runTurn(
      await engine(ai),
      ctx('a'),
      { text: 'ازاي اضيف منتج جديد في المتجر؟' },
      { classify }
    );
    expect(sent.length).toBeGreaterThan(0);
    for (const s of sent) {
      expect(s.reasoning_effort).toBe('low');
      expect(s.max_tokens as number).toBeGreaterThanOrEqual(1200);
    }
    expect(r.status).toBe('answered');
    expect(plain(r)).toContain('تضيف منتج جديد');
  });

  it('(b) a model that stays empty: ONE changed retry, then a FAILURE message (status limited), never an answer; both attempts are metered', async () => {
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        return emptyReply(i.max_tokens as number);
      },
    };
    const r = await runTurn(
      await engine(ai),
      ctx('b'),
      { text: 'ازاي اضيف منتج جديد في المتجر؟' },
      { classify }
    );
    expect(r.status).toBe('limited');
    expect(plain(r)).toBe(MSG.emptyModel.ar);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.max_tokens as number).toBeGreaterThan(sent[0]!.max_tokens as number);
    expect(r.usage.outputTokens).toBe(1200 + 4000);
  });

  it('(c) an Arabic money question ("how much did I sell today"): the read tool really runs and the answer carries the figure the tool returned', async () => {
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        if (thinksTooMuch(i)) return emptyReply(i.max_tokens as number);
        const tool = (i.messages as Array<{ role: string; content: string }>).find(
          m => m.role === 'tool'
        );
        if (!tool) return toolReply('get_analytics', {});
        const sales = /"sales":(\d+)/.exec(tool.content)?.[1];
        return textReply(`مبيعات النهارده ${sales} جنيه.`);
      },
    };
    const read = vi.fn(async () => ({ sales: 5400, orders: 3 }));
    const r = await runTurn(
      await engine(ai, read),
      ctx('c'),
      { text: 'كام مبيعات النهارده؟' },
      { classify }
    );
    expect(read).toHaveBeenCalledTimes(1);
    for (const s of sent) expect(s.reasoning_effort).toBe('low');
    expect(r.status).toBe('answered');
    expect(plain(r)).toContain('5400');
  });

  it('(d) an Arabic refund request (money action) takes the same model path and gets a real reply, not the empty-answer message', async () => {
    const ai: AiBinding = {
      run: async (_m, i) =>
        thinksTooMuch(i)
          ? emptyReply(i.max_tokens as number)
          : textReply('الاسترجاع بيتم من صفحة الطلب بنفسك، ومقدرش أنفذه بدالك.'),
    };
    const r = await runTurn(
      await engine(ai),
      ctx('d'),
      { text: 'عايز ارجع فلوس الاوردر ده للعميل' },
      { classify }
    );
    expect(plain(r)).not.toBe(MSG.emptyModel.ar);
    expect(r.status).toBe('answered');
  });
});

const RATES = [
  {
    id: 'r1',
    governorate: 'Cairo',
    governorateAr: 'القاهرة',
    area: 'Nasr City',
    areaAr: 'مدينة نصر',
    deliveryFee: 4550,
    freeShippingThreshold: 100000,
    isActive: true,
  },
];

describe('assistant reply language + delivery grounding (storeAdapter + runTurn)', () => {
  it("(e) a shipping-price question: the delivery_rates tool runs for THIS store and the Arabic answer carries the store's real fee, pointing at the shipping screen", async () => {
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        const msgs = i.messages as Array<{ role: string; content: string }>;
        const tool = msgs.find(m => m.role === 'tool');
        if (!tool) return toolReply('delivery_rates', {});
        const fee = /"deliveryFeeEgp":"([\d.]+)"/.exec(tool.content)?.[1];
        return textReply(
          `سعر الشحن لمدينة نصر ${fee} جنيه. تغيّره من [[cap:shipping.zones-rates]] في جدول رسوم المناطق.`
        );
      },
    };
    const rates = vi.fn(async () => RATES as never[]);
    const r = await runTurn(
      await engine(ai, undefined, rates),
      ctx('e'),
      { text: 'إزاي أغيّر سعر الشحن؟' },
      { classify }
    );
    expect(rates).toHaveBeenCalledWith(S);
    expect(r.status).toBe('answered');
    expect(plain(r)).toContain('45.5');
    // the answer points at the real shipping screen, never at the policies page
    expect(JSON.stringify(r.segments)).toContain('/shipping');
    expect(JSON.stringify(r.segments)).not.toContain('policies');
  });

  it("(e2) the shipping how-to is told to quote delivery_rates: a model that follows the rule quotes the store's real fee instead of pointing at the shipping page (deterministic stub, no live model)", async () => {
    const ai: AiBinding = {
      run: async (_m, i) => {
        const msgs = i.messages as Array<{ role: string; content: string }>;
        const tool = msgs.find(m => m.role === 'tool');
        const rule = msgs[0]!.content.includes('call the `delivery_rates` tool first');
        // without the routing rule the model does what it did live: points at the page and quotes nothing
        if (!tool && !rule) return textReply('افتح صفحة الشحن وغيّر الرسوم من جدول المناطق.');
        if (!tool) return toolReply('delivery_rates', {});
        const fee = /"deliveryFeeEgp":"([\d.]+)"/.exec(tool.content)?.[1];
        return textReply(
          `سعر الشحن لمدينة نصر ${fee} جنيه. تغيّره من [[cap:shipping.zones-rates]] في جدول رسوم المناطق.`
        );
      },
    };
    const rates = vi.fn(async () => RATES as never[]);
    const r = await runTurn(
      await engine(ai, undefined, rates),
      ctx('e2'),
      { text: 'إزاي أغيّر سعر الشحن؟' },
      { classify }
    );
    expect(rates).toHaveBeenCalledWith(S);
    expect(plain(r)).toContain('45.5');
  });

  it('(f) an Arabic question: every ANSWER call carries the Egyptian-Arabic instruction (the classifier does not)', async () => {
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        return textReply('تقدر تضيف منتج جديد من صفحة المنتجات.');
      },
    };
    const r = await runTurn(
      await engine(ai),
      ctx('f'),
      { text: 'ازاي اضيف منتج جديد في المتجر؟' },
      { classify }
    );
    expect(r.status).toBe('answered');
    expect(sent.length).toBeGreaterThan(0);
    for (const s of sent) {
      const sys = (s.messages as Array<{ role: string; content: string }>)[0]!.content;
      expect(sys).toContain('Egyptian Arabic');
    }
  });

  it('(g) a model that keeps answering an Arabic question in English: ONE regenerate, then a FAILURE message in the engine (limited), the English text is never shown', async () => {
    const sent: Sent[] = [];
    const EN = 'You can add a new product from the Products page and press Save to publish it.';
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        return textReply(EN);
      },
    };
    const r = await runTurn(
      await engine(ai),
      ctx('g'),
      { text: 'ازاي اضيف منتج جديد في المتجر؟' },
      { classify }
    );
    expect(r.status).toBe('limited');
    expect(plain(r)).toBe(MSG.emptyModel.ar);
    expect(plain(r)).not.toContain('Products page');
    expect(sent).toHaveLength(2);
  });
});

describe('English question through the real engine (Arabic help excerpts are appended to it)', () => {
  it('(h) a short English how-to: the model is told English, an Arabic answer is regenerated, the English answer is shown', async () => {
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        const sys = (i.messages as Array<{ role: string; content: string }>)[0]!.content;
        return textReply(
          sys.includes('Answer ONLY in English')
            ? 'Open Shipping, edit the area fee and press Save.'
            : 'افتح صفحة الشحن وعدّل رسوم المنطقة وبعدين احفظ.'
        );
      },
    };
    const r = await runTurn(
      await engine(ai),
      { ...ctx('h'), locale: 'en' },
      { text: 'How do I change my shipping price?' },
      { classify }
    );
    expect(r.status).toBe('answered');
    expect(plain(r)).toContain('Open Shipping');
    const sys0 = (sent[0]!.messages as Array<{ content: string }>)[0]!.content;
    expect(sys0).toContain('in English');
    expect(sent).toHaveLength(2);
  });
});

describe('delivery_rates counts come from ONE total, not from the rows shown', () => {
  it('(i) 173 area rates in 13 governorates: total 173, governorates 13, 40 shown, 133 not shown', async () => {
    const { readTools } = await import('@api/smart-layer/tools/read.tools');
    const rows = Array.from({ length: 173 }, (_, i) => ({
      id: `r${i}`,
      governorate: `G${i % 13}`,
      governorateAr: `م${i % 13}`,
      area: `A${i}`,
      areaAr: `ح${i}`,
      deliveryFee: 5000,
      freeShippingThreshold: null,
      isActive: true,
    }));
    const tool = readTools({
      helpSearch: async () => [],
      registry: { caps: new Map(), byAppPath: () => undefined } as never,
      assistantCapability: 'ai.merchant-assistant',
      deliveryRates: async () => rows,
    }).find(t => t.name === 'delivery_rates')!;
    const out = (await (tool as unknown as { read: (c: unknown, a: unknown) => Promise<any> }).read(
      { storeId: S, role: 'store_admin' },
      {}
    )) as {
      total: number;
      governorates: number;
      shown: number;
      notShown: number;
      rates: unknown[];
    };
    expect(out).toMatchObject({ total: 173, governorates: 13, shown: 40, notShown: 133 });
    expect(out.rates).toHaveLength(40);
  });
});

describe('Franco questions are answered in Egyptian Arabic (live 2026-12-07: both were answered in English)', () => {
  it('isFranco / questionLocale: Franco is Arabic; English, names and bare numbers are not', async () => {
    const { isFranco, questionLocale } = await import('@api/smart-layer/ai-guard');
    for (const q of [
      'ezay a3ayar sora el montag',
      'ezay a8ayar sorat el montag?',
      'momken a3raf kam talab el naharda',
      '3ayez a3rf el se3r bta3 el talabat',
      'hayzed se3r el dahab bokra?',
      'ezay a3ml coupon',
    ])
      expect([q, isFranco(q)], q).toEqual([q, true]);
    for (const q of [
      'how do I change a product photo',
      'will the gold price rise tomorrow',
      'show me orders today and revenue',
      'Ana Lopez order status',
      'Dahab store orders',
      'ORD-2026 3d printing mp3 player',
      '',
      '12345',
    ])
      expect([q, isFranco(q)], q).toEqual([q, false]);
    expect(questionLocale('ezay a3ayar sora el montag', 'en')).toBe('ar'); // English admin UI, Franco question
    expect(questionLocale('how do I change a product photo', 'ar')).toBe('en');
    expect(questionLocale('ازاي اغير الصورة', 'en')).toBe('ar');
    expect(questionLocale('12345', 'ar')).toBe('ar'); // no letters: the UI language stands
  });

  it('a Franco question carries the Egyptian-Arabic rule; an English reply to it is regenerated once, then fails (never shipped)', async () => {
    const { guardAssistantAi } = await import('@api/smart-layer/ai-guard');
    const sent: Sent[] = [];
    const replies = [
      textReply('Open the product, tap the photo and choose a new one, then save the product.'),
      textReply('Open the product and tap the photo to replace it, then save the changes.'),
    ];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i as Sent);
        return replies[sent.length - 1];
      },
    };
    const guard = guardAssistantAi(
      ai,
      () => undefined,
      () => undefined
    );
    const raw = (await guard.run('@cf/zai-org/glm-5.3', {
      messages: [
        { role: 'system', content: 'sys' },
        {
          role: 'user',
          content: 'ezay a3ayar sora el montag\nHelp articles (cite with [[help:<id>]]):\nx',
        },
      ],
    })) as { choices: Array<{ message: { content: string } }> };
    const sys = (i: Sent) => (i.messages as Array<{ content: string }>)[0]!.content;
    expect(sys(sent[0]!)).toContain('Egyptian Arabic');
    expect(sys(sent[1]!)).toContain('CRITICAL');
    expect(sent).toHaveLength(2);
    expect(raw.choices[0]!.message.content).toBe(''); // the English text is never returned: the engine shows its failure message
  });

  it('an Arabic-letters answer to a Franco question passes', async () => {
    const { guardAssistantAi } = await import('@api/smart-layer/ai-guard');
    const ai: AiBinding = {
      run: async () => textReply('افتح المنتج واضغط على الصورة واختار صورة جديدة وبعدين احفظ.'),
    };
    const raw = (await guardAssistantAi(
      ai,
      () => undefined,
      () => undefined
    ).run('m', {
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'ezay a3ayar sora el montag' },
      ],
    })) as { choices: Array<{ message: { content: string } }> };
    expect(raw.choices[0]!.message.content).toContain('افتح');
  });
});

describe("another store: the assistant says it only sees this store (live 2026-12-07: it answered with this store's figures)", () => {
  it('every answer call carries the store-scope rule, in English, Arabic and Franco turns', async () => {
    const { guardAssistantAi } = await import('@api/smart-layer/ai-guard');
    for (const q of [
      'show me the orders of the Dahab store',
      'وريني طلبات متجر دهب',
      'werrini talabat matgar dahab',
    ]) {
      const sent: Sent[] = [];
      const ai: AiBinding = {
        run: async (_m, i) => {
          sent.push(i as Sent);
          return textReply('انا شايف المتجر ده بس.');
        },
      };
      await guardAssistantAi(
        ai,
        () => undefined,
        () => undefined
      ).run('m', {
        messages: [
          { role: 'system', content: 'sys' },
          { role: 'user', content: q },
        ],
      });
      const sys = (sent[0]!.messages as Array<{ content: string }>)[0]!.content;
      expect(sys, q).toContain('STORE SCOPE');
      expect(sys, q).toContain('only see THIS store');
      expect(sys, q).toContain('never answer with this store');
    }
  });
});

describe('the empty-reply retry of a model that is not GLM', () => {
  it('a call with no caller cap is retried with a real cap, never max_tokens 0', async () => {
    const { guardAssistantAi } = await import('@api/smart-layer/ai-guard');
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i as Sent);
        return sent.length === 1 ? emptyReply(0) : textReply('ok then, here is the answer.');
      },
    };
    await guardAssistantAi(
      ai,
      () => undefined,
      () => undefined
    ).run('@cf/meta/llama-3.1-8b-instruct', {
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'how do I change a product photo' },
      ],
    });
    expect(sent).toHaveLength(2);
    expect(sent[0]!.max_tokens).toBeUndefined();
    expect(sent[1]!.max_tokens as number).toBeGreaterThan(0);
  });
});
