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

  it('(b) a model that stays empty: ONE changed retry, then a plain sentence with the guide link, never an empty reply; both attempts are metered', async () => {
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
    expect(plain(r)).not.toBe(MSG.emptyModel.ar);
    // the guide's own steps, from step 1 (round 3; before: "could not answer")
    expect(plain(r)).toContain('دي الخطوات');
    expect(plain(r)).toMatch(/^1\. /m);
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent[1]!.messages)).toContain('ANSWER NOW'); // the retry changed more than the cap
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
        const sales = /"totalRevenue":"(\d+)/.exec(tool.content)?.[1];
        return textReply(`مبيعات النهارده ${sales} جنيه.`);
      },
    };
    // the shape of the Merchant MCP's analytics read (amounts already written out by the read seam's caller)
    const read = vi.fn(async () => ({
      currency: 'EGP',
      stats: { totalRevenue: '5400 EGP', totalOrders: 3 },
      topProducts: [],
      lowStock: [],
    }));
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

  it('(g) a model that keeps answering an Arabic question in English: ONE regenerate, then a plain Arabic sentence, the English text is never shown', async () => {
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
    expect(plain(r)).not.toBe(MSG.emptyModel.ar);
    expect(plain(r)).toContain('دي الخطوات');
    expect(plain(r)).toMatch(/^1\. /m);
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
    // The always-present store-scope rule also says "(CRITICAL)", so a bare 'CRITICAL' proves nothing: assert the retry-only language rule.
    expect(sys(sent[0]!)).not.toContain('previous answer was in the wrong language');
    expect(sys(sent[1]!)).toContain('REPLY LANGUAGE (CRITICAL)');
    expect(sys(sent[1]!)).toContain('your previous answer was in the wrong language');
    expect(sent).toHaveLength(2);
    // the English text is never returned: a plain Arabic sentence (no guide id in this prompt) takes its place, never an empty reply
    expect(raw.choices[0]!.message.content).toContain('مقدرتش');
    expect(raw.choices[0]!.message.content).not.toContain('Open the product');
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

// ---- round 2 (live retest 2026-12-07): empty answers, raw markup, empty slot, wrong chip ---------------------------------------------------------
describe('round 2: what ships is a whole answer, in plain text, with links from the guide used', () => {
  const GLM = '@cf/zai-org/glm-5.3';
  const quiet = [() => undefined, () => undefined] as const;
  const userWith = (q: string, help = 'custom-domain', caps = 'onboarding.setup-guide') =>
    `${q}\nHelp articles (cite with [[help:<id>]]):\n[${help}] Custom domain\nsome excerpt\nScreens you may cite with [[cap:<id>]]:\n${caps}: Setup guide checklist`;
  const run = async (
    ai: AiBinding,
    q: string,
    links?: Parameters<typeof import('@api/smart-layer/ai-guard').guardAssistantAi>[4]
  ) => {
    const { guardAssistantAi } = await import('@api/smart-layer/ai-guard');
    const raw = (await guardAssistantAi(ai, ...quiet, undefined, links).run(GLM, {
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: userWith(q) },
      ],
    })) as { choices: Array<{ message: { content: string } }> };
    return raw.choices[0]!.message.content;
  };

  it('the empty-slot check no longer reads the gap between two bold spans as an empty bold (the coupon how-to failed it twice, live)', async () => {
    const { hasEmptySlot } = await import('@api/smart-layer/ai-guard');
    expect(hasEmptySlot('Choose **Percentage** **Fixed amount** and press **Save**.')).toBe(false);
    expect(hasEmptySlot('Set the **Type**: **Percentage**')).toBe(false);
    // a REAL empty bold still counts
    expect(hasEmptySlot('Name it **  ** and save.')).toBe(true);
    expect(hasEmptySlot('Use the code **** at checkout.')).toBe(true);
  });

  it('a good how-to with adjacent bold spans is shipped once, with no ** left (one model call, no regenerate)', async () => {
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i as Sent);
        return textReply(
          '1. Open **Coupons** **Create coupon**.\n2. Pick the **Type** and press **Save**.'
        );
      },
    };
    const out = await run(ai, 'How do I add a discount coupon?');
    expect(sent).toHaveLength(1);
    expect(out).not.toContain('**');
    expect(out).toContain('Open Coupons Create coupon.');
  });

  it('markup the panel cannot render is removed: bold, backticks, headings; the words stay', async () => {
    const { plainAnswer } = await import('@api/smart-layer/ai-guard');
    expect(plainAnswer('## Steps\n**Open** `Settings` then __Domain__.')).toBe(
      'Steps\nOpen Settings then Domain.'
    );
    expect(plainAnswer('a ** b')).toBe('a  b'); // a stray marker never survives either
  });

  it('a quoted example value keeps its words: the engine\'s quoted-label rail no longer leaves "reachable at ." behind (live: the domain answer)', async () => {
    const { plainAnswer } = await import('@api/smart-layer/ai-guard');
    const { renderReply } = await import('@ebda/shared/smart-layer');
    const reg = { caps: new Map(), byAppPath: () => undefined } as never;
    const model = 'Your store will be reachable at `"shop.example.com"`. Or at “my-store.com”.';
    const flat = (t: string) =>
      renderReply(t, reg, 'en', [])
        .segments.map(s => ('text' in s ? s.text : ''))
        .join('');
    // the defect, on the old path: the rail removes the quoted domain and leaves an empty place
    expect(flat(model)).not.toContain('shop.example.com');
    // the fix: the quotes are gone before the rail, the domain stays
    expect(flat(plainAnswer(model))).toContain('reachable at shop.example.com');
    expect(flat(plainAnswer(model))).toContain('my-store.com');
  });

  it('a screen chip outside the cited guide is replaced by the guide\'s own screen (live: "connect a domain" ended on the setup checklist)', async () => {
    const links = {
      capsOfHelp: async (ids: string[]) => (ids.includes('custom-domain') ? ['store.domain'] : []),
    };
    const out = await run(
      {
        run: async () =>
          textReply(
            'Open the domain page and add it. [[help:custom-domain]] [[cap:onboarding.setup-guide]]'
          ),
      },
      'how do I connect a domain',
      links
    );
    expect(out).toContain('[[cap:store.domain]]');
    expect(out).not.toContain('onboarding.setup-guide');
  });

  it("with no guide cited a chip the engine offered (or a screen tool returned) stays; a tool's screen is not swapped for another; a chip nobody offered becomes the tool's screen, or goes", async () => {
    const { restrictScreens } = await import('@api/smart-layer/ai-guard');
    const offered =
      'q\nScreens you may cite with [[cap:<id>]]:\norder.list-detail: Orders\nproduct.list-search: Products';
    const inputs = {
      messages: [
        { role: 'user', content: offered },
        {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'c', function: { name: 'get_analytics' } }],
        },
        { role: 'tool', content: '{"capabilityId":"shipping.zones-rates","screen":"/s"}' },
      ],
    };
    // offered and no guide: kept as the model wrote it (no tool called is no reason to drop it)
    expect(await restrictScreens('Open [[cap:order.list-detail]] and pick it.', inputs, {})).toBe(
      'Open [[cap:order.list-detail]] and pick it.'
    );
    expect(await restrictScreens('See [[cap:product.list-search]] here', inputs, {})).toContain(
      '[[cap:product.list-search]]'
    );
    expect(await restrictScreens('a [[cap:shipping.zones-rates]] b', inputs, {})).toContain(
      'shipping.zones-rates'
    );
    // not offered: the sentence keeps its object (the title when known), never a hole
    expect(await restrictScreens('Open [[cap:unknown.thing]] now', inputs, {})).toBe(
      'Open [[cap:shipping.zones-rates]] now' // the screen the tool returned
    );
    expect(
      await restrictScreens(
        'Open [[cap:unknown.thing]] now',
        { messages: [{ role: 'user', content: 'x' }] },
        {}
      )
    ).toBe('Open now');
    const titled = { messages: [{ role: 'user', content: offered }] };
    expect(await restrictScreens('Open [[cap:order.list-detail]] now', titled, {})).toContain(
      'order.list-detail'
    );
  });

  it("the engine's style rewrite coming back empty stays empty, so the engine keeps its good first answer (never the 'could not answer' sentence)", async () => {
    const { guardAssistantAi } = await import('@api/smart-layer/ai-guard');
    const ai: AiBinding = { run: async (_m, i) => emptyReply(i.max_tokens as number) };
    const raw = (await guardAssistantAi(ai, ...quiet, undefined, undefined).run(GLM, {
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: userWith('كام طلب النهارده؟') },
        { role: 'assistant', content: 'النهارده 11 طلب بإجمالي 43,936 جنيه.' },
        {
          role: 'user',
          content: 'أعد كتابة الرد بالعربي المصري البسيط في جمل كاملة، من غير فصحى رسمية.',
        },
      ],
      tools: [],
    })) as { choices: Array<{ message: { content: string } }> };
    expect(raw.choices[0]!.message.content).toBe('');
  });

  it('a row id the read returned never reaches the merchant', async () => {
    const id = '0b8a6f0e-4c1d-4e0e-9c3a-5d6f7a8b9c0d';
    const out = await run(
      { run: async () => textReply(`Order ORD-1 (${id}) is Confirmed. Id: ${id}.`) },
      'status of order ORD-1'
    );
    expect(out).not.toContain(id);
    expect(out).toContain('Order ORD-1 is Confirmed.');
  });

  it("a model that gives nothing twice gets a plain sentence with the guide link in the question's language, never an empty reply", async () => {
    const mk = (): AiBinding => ({ run: async (_m, i) => emptyReply(i.max_tokens as number) });
    const ar = await run(mk(), 'ازاي اضيف كوبون خصم؟');
    expect(ar).toContain('مقدرتش');
    expect(ar).toContain('[[help:custom-domain]]'); // the guide the engine retrieved for the question
    const en = await run(mk(), 'How do I add a discount coupon?');
    expect(en).toContain('I could not write the full answer');
    expect(en).toContain('[[help:custom-domain]]');
  });

  it('a retry is not the same request with more room: it tells the model to answer now', async () => {
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i as Sent);
        return sent.length === 1 ? emptyReply(1200) : textReply('Open Coupons and press Create.');
      },
    };
    const out = await run(ai, 'How do I add a discount coupon?');
    expect(out).toBe('Open Coupons and press Create.');
    expect(JSON.stringify(sent[1]!.messages)).toContain('ANSWER NOW');
    expect(JSON.stringify(sent[0]!.messages)).not.toContain('ANSWER NOW');
  });

  it('an answer that fails the language check twice is a plain sentence, not an empty reply', async () => {
    const ai: AiBinding = {
      run: async () => textReply('You can add a coupon from the Coupons page and save it.'),
    };
    const out = await run(ai, 'ازاي اضيف كوبون خصم؟');
    expect(out).toContain('مقدرتش');
    expect(out).not.toContain('Coupons page');
  });
});

describe('round 2: the reply language is decided once from the question (Franco product questions, order numbers)', () => {
  it('Franco questions about price, stock and quantity are Egyptian Arabic (live: a Franco product question was answered in English)', async () => {
    const { isFranco, questionLocale } = await import('@api/smart-layer/ai-guard');
    for (const q of [
      'se3r w el makhzoun bta3 Calm Rings Bracelet',
      'fadel kam men Echo Earrings',
      'kam se3r Calm Rings Bracelet w kam fadel menha?',
      'ezay a3ml kod khasm',
      'momken te2olly se3r Calm Rings w el kamya',
    ]) {
      expect(isFranco(q), q).toBe(true);
      expect(questionLocale(q, 'en'), q).toBe('ar');
    }
  });
  it('an English question that names an order number or a code stays English', async () => {
    const { questionLocale } = await import('@api/smart-layer/ai-guard');
    for (const q of [
      'status of order ORD-TPOI48-AF32F',
      'show order ORD-TPOBKP-ESDNA total',
      'what is the code SUMMER10 worth',
      'price and stock of Calm Rings Bracelet',
      'Dahab store sales yesterday',
    ])
      expect(questionLocale(q, 'ar'), q).toBe('en');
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
