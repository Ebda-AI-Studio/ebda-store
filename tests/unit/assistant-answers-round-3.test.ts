/**
 * Round 3 of the assistant's answers (live test 3, 2026-12-07). Every case runs the REAL engine (runTurn) with the REAL storeAdapter, tools, tool choice,
 * help text and rails; only the Workers AI binding is scripted and the store's reads are stubbed. The raw model texts are RECONSTRUCTIONS: the real ones
 * of that day were not available. `engineOnly` runs the same text through the engine's rails without our step in front, and shows the damage the merchant saw.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const STORE_ID = '11111111-1111-4111-8111-111111111111';
const db = vi.hoisted(() => ({ products: [] as Array<{ status: string; deletedAt: null }> }));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: vi.fn(async () => ({
    store: { findUnique: async () => ({ id: 's', slug: 's', domain: null }) },
    product: {
      count: async ({ where }: { where: { status: string } }) =>
        db.products.filter(p => p.status === where.status).length,
    },
  })),
  storeSmartLayer: vi.fn(),
}));
vi.mock('@api/services/plan.service', () => ({
  planService: { listPlans: vi.fn(async () => []) },
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn(async () => true) }));
vi.mock('@api/services/ai.service', () => ({ recordUsage: vi.fn(async () => undefined) }));
vi.mock('@api/lib/ai-quota', () => ({ assertAiQuota: vi.fn(async () => undefined) }));
vi.mock('@api/lib/store-ai-switch', () => ({ isStoreAiEnabled: vi.fn(async () => true) }));
vi.mock('@api/lib/search/embedding-provider', () => ({ getEmbeddingProvider: () => null }));
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => undefined }));

import {
  memoryStorage,
  renderReply,
  runTurn,
  stripDoneClaims,
  checkBindingClaims,
  allowLinks,
  type AiBinding,
  type TurnCtx,
} from '@ebda/shared/smart-layer';
import { storeAdapter } from '@api/smart-layer/adapter';
import { TURN_LIMIT_MS, hasEmptySlot } from '@api/smart-layer/ai-guard';
import { turnText, isFollowUp, withMerchantWords } from '@api/smart-layer/follow-up';
import { helpCorpus, wholeGuides } from '@api/smart-layer/help-index';
import { productCounts } from '@api/smart-layer/merchant-read';
import { loadStoreRegistry } from '@api/smart-layer/registry';
import { dropStrayPointer, tidyDanglingLeadIn } from '@api/smart-layer/tidy-segments';

const registry = await loadStoreRegistry();
const corpus = await helpCorpus();
afterEach(() => vi.useRealTimers());

const read = async (_c: unknown, name: string): Promise<unknown> => {
  if (name === 'admin_get_analytics')
    return { currency: 'EGP', stats: { totalOrders: 12, totalRevenue: '43,996.00 EGP' } };
  if (name === 'admin_list_orders')
    return { orders: [], pagination: { page: 1, limit: 10, total: 12 } };
  if (name === 'admin_list_products')
    return { products: [], pagination: { total: 12 }, countsByStatus: await productCounts('s') };
  throw new Error(name);
};
type Step = string | { tool: string; args?: unknown } | { hang: true };
const guideHits = async (id: string, locale: 'ar' | 'en', piece = 0) => {
  const d = corpus.docs.find(x => x.articleId === id && x.locale === locale)!;
  const hit = { articleId: id, title: d.title, url: d.url, appPath: d.appPath, score: 0.9 };
  return wholeGuides([{ ...hit, text: d.chunks[piece]! }], locale, corpus);
};

async function ask(
  q: string,
  script: Step[],
  o: { guide?: string; ui?: 'ar' | 'en'; storage?: ReturnType<typeof memoryStorage> } = {}
) {
  let calls = 0;
  const ai: AiBinding = {
    run: async () => {
      const s = script[Math.min(calls++, script.length - 1)]!;
      if (typeof s === 'object' && 'hang' in s) return new Promise(() => undefined);
      const message =
        typeof s === 'string'
          ? { content: s }
          : {
              content: '',
              tool_calls: [
                { id: 'c', function: { name: s.tool, arguments: JSON.stringify(s.args ?? {}) } },
              ],
            };
      return { choices: [{ message }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
    },
  };
  const storage = o.storage ?? memoryStorage();
  const turn = await turnText(q, o.ui ?? 'en', () => storage.loadTurns(STORE_ID, 'c', 12));
  const hits = o.guide ? await guideHits(o.guide, turn.locale) : [];
  const base = {
    ...storeAdapter({
      storeId: STORE_ID,
      ai,
      locale: turn.locale,
      help: { kv: undefined, embed: undefined, vectors: undefined },
      tools: { read: read as never },
      controls: {
        flags: async () => ({ global: { mode: 'act' as const }, product: {}, killedTools: [] }),
        mode: async () => 'answer-only' as const,
        aiOn: async () => true,
      },
    }),
    helpSearch: async () => hits,
    storage,
    quota: { assertTurn: async () => undefined, record: async () => undefined },
  };
  const ctx = {
    product: 'store',
    storeId: STORE_ID,
    userId: 'u',
    role: 'store_admin',
    locale: turn.locale,
    now: Date.now(),
    conversationId: 'c',
    releaseId: 'r',
  } as TurnCtx;
  const audits: Array<{ toolsOffered: string[]; rails: Record<string, unknown> }> = [];
  const append = storage.appendAudit.bind(storage);
  storage.appendAudit = async r => {
    audits.push(r as never);
    return append(r);
  };
  const r = await runTurn(
    turn.text === q ? base : withMerchantWords(base, q),
    ctx,
    {
      text: turn.text,
    },
    { classify: async () => ({ inScope: true, abuse: false, injection: false }) }
  );
  const segs = tidyDanglingLeadIn(dropStrayPointer(r.segments, turn.text)) as never as Array<
    Record<string, string>
  >;
  const text = segs.map(s => s.text ?? s.label ?? s.title ?? '').join('');
  return { r, text, segs, calls: () => calls, audit: audits[0]!, locale: turn.locale };
}

/** Written apart from the code under test: what a merchant must never read. */
function expectWhole(text: string): void {
  expect(text.trim()).not.toBe('');
  expect(text).not.toMatch(/\b(?:at|for|in|read|named|is|to|see|becomes)\s*[.,](?:\s|$)/i);
  expect(text).not.toMatch(/(?:شوف|في|على|اسمه)\s*[.،,](?:\s|$)/);
  expect(text).not.toMatch(/ {2,}|\(\s*\)|""|«\s*»/);
  expect(text).not.toMatch(
    /could not confirm|left it out|فشيلته|Nothing has been changed|مفيش حاجة اتغيرت/
  );
  const first = /^\s*(\d+)[.)]\s+(.*)$/m.exec(text);
  if (first) {
    expect(first[1]).toBe('1');
    expect(first[2]).not.toMatch(/^(?:Alternatively|Otherwise|Or)\b|^أو\s/);
  }
}
/** The engine's rails alone, as they ran on the live answers. */
async function engineOnly(text: string, guide?: string, locale: 'ar' | 'en' = 'en') {
  const t = checkBindingClaims(stripDoneClaims(text, false, locale).text, [], ['{"n":12}']).text;
  const hits = guide ? await guideHits(guide, locale) : [];
  const segs = allowLinks(renderReply(t, registry, locale, hits).segments, []).segments;
  return segs.map(s => ('text' in s ? s.text : 'label' in s ? s.label : s.title)).join('');
}

const DOMAIN = `1. Enter your domain on the Domain page of your store.
2. Add the DNS records shown on the page at your domain registrar. The status reads "Pending DNS verification" while it is checked.
3. When your DNS is confirmed the status becomes "Verified" and your store is reachable at https://yourshop.com.`;
const INVOICE = `1. You can open your store and go to Invoices & credit notes to see every document and print one.
2. Alternatively, open the order itself: each order page also lists its own documents.`;

describe('the wrong answers of test 3', () => {
  it('row 18, domain: the rails cut three holes; now every sentence is whole', async () => {
    const before = await engineOnly(DOMAIN, 'custom-domain');
    expect(before).toMatch(/reachable at ?\./);
    expect(before).not.toContain('Pending');
    const a = await ask('How do I connect my own domain?', [DOMAIN], { guide: 'custom-domain' });
    expectWhole(a.text);
    for (const w of ['Pending DNS verification', 'becomes Verified', 'yourshop.com.'])
      expect(a.text).toContain(w);
    expect(a.calls()).toBe(1);
  });
  it('row N14, invoice: the rail dropped step 1 ("you can" beside "invoice"); now it is there', async () => {
    expect(await engineOnly(INVOICE, 'invoices-and-credit-notes')).toMatch(/^1\. Alternatively/);
    const a = await ask('How do I print an invoice?', [INVOICE], {
      guide: 'invoices-and-credit-notes',
    });
    expectWhole(a.text);
    expect(a.text).toMatch(/^1\. Open your store and go to Invoices/);
    expect(a.text).toContain('2. Alternatively');
  });
  it.each(['اتعمل النهارده 12 طلب.', 'النهارده اتعمل 12 طلب عندك.', 'تم إنشاء 12 طلب النهارده.'])(
    'rows N8b and N13: "%s" became "nothing changed yet"',
    async raw => {
      expect(await engineOnly(raw, undefined, 'ar')).toContain('لسه مفيش حاجة اتغيرت');
      const a = await ask('كام طلب اتعمل النهارده؟', [
        { tool: 'list_orders', args: { period: 'today' } },
        raw,
      ]);
      expectWhole(a.text);
      expect(a.text).toContain('12 طلب');
    }
  );
  it('rows 3a, 3b, 21, coupon: content in brackets is not an empty slot', () => {
    for (const t of ['Type a code (`SUMMER20`).', 'Open Coupons ([[cap:marketing.coupons]]).'])
      expect(hasEmptySlot(t)).toBe(false);
    for (const t of ['Type a code ().', 'an area like  needs a fee', 'open ** **'])
      expect(hasEmptySlot(t)).toBe(true);
  });
  it.each([
    ['How do I add a discount coupon?', 'en'],
    ['ازاي أضيف كوبون خصم؟', 'ar'],
    ['ezay a3mel kod khasm', 'ar'],
  ])('a model that gives nothing: "%s" still gets every step from 1 to 7', async (q, locale) => {
    const a = await ask(q, ['', ''], { guide: 'coupons' });
    expect(a.locale).toBe(locale);
    expectWhole(a.text);
    for (const n of [1, 2, 3, 4, 5, 6, 7]) expect(a.text).toMatch(new RegExp(`^${n}\\. `, 'm'));
  });
  it('row N11: products are counted per status in the database, not on the page', async () => {
    db.products = [
      ...Array.from({ length: 11 }, () => ({ status: 'active', deletedAt: null })),
      { status: 'draft', deletedAt: null },
    ];
    expect(await productCounts('s')).toEqual({ active: 11, draft: 1, archived: 0 });
  });
});

describe('the model gets whole guides', () => {
  it('no piece of a list of steps is cut inside a line, and a match in the middle brings step 1', async () => {
    for (const locale of ['ar', 'en'] as const) {
      const chunks = corpus.docs.find(
        d => d.articleId === 'coupons' && d.locale === locale
      )!.chunks;
      const middle = chunks.findIndex(c => /^7\. /m.test(c));
      const [h] = await guideHits('coupons', locale, middle);
      for (const n of [1, 4, 7]) expect(h!.text).toMatch(new RegExp(`^${n}\\. `, 'm'));
    }
  });
});

describe('a follow-up keeps the subject', () => {
  const FIRST = {
    en: 'How many orders did I get today?',
    ar: 'كام طلب جالي النهارده؟',
    franco: 'kam talab gali enaharda',
  };
  it.each([
    [FIRST.en, 'and yesterday?', 'en'],
    [FIRST.en, 'what about last month?', 'en'],
    [FIRST.en, 'and the day before?', 'en'],
    [FIRST.en, 'yesterday?', 'en'],
    [FIRST.en, 'and this week?', 'en'],
    [FIRST.ar, 'وامبارح؟', 'ar'],
    [FIRST.ar, 'طب وامبارح؟', 'ar'],
    [FIRST.ar, 'والشهر اللي فات؟', 'ar'],
    [FIRST.ar, 'والأسبوع اللي فات؟', 'ar'],
    [FIRST.ar, 'امبارح؟', 'ar'],
    [FIRST.franco, 'w embare7?', 'ar'],
    [FIRST.franco, 'tab w embare7?', 'ar'],
    [FIRST.franco, 'w el shahr elly fat?', 'ar'],
    [FIRST.franco, 'w el osbo3 elly fat?', 'ar'],
    [FIRST.franco, 'embare7?', 'ar'],
  ])('"%s" then "%s"', async (first, next, locale) => {
    const storage = memoryStorage();
    const ok = locale === 'ar' ? 'عندك 12 طلب.' : 'You have 12 orders.';
    const step = { tool: 'list_orders', args: { period: 'today' } };
    await ask(first, [step, ok], { storage });
    const b = await ask(next, [step, ok], { storage });
    expect(b.locale).toBe(locale);
    expect(b.audit.toolsOffered).toContain('list_orders');
    expect(b.text).toContain('12');
    const rows = await storage.loadTurns(STORE_ID, 'c', 12);
    expect(rows.filter(t => t.role === 'merchant').map(t => t.maskedText)).toEqual([first, next]);
  });
  it('a question of its own, and a request for a change before it, are left alone', async () => {
    for (const q of ['How do I add a coupon?', 'وكام عميل عندي؟', 'and how many customers?', 'hi'])
      expect(isFollowUp(q)).toBe(false);
    const before = async () => [{ role: 'merchant', maskedText: 'Delete the product Echo' }];
    expect((await turnText('and yesterday?', 'en', before)).text).toBe('and yesterday?');
  });
});

describe('what is made up still does not get through', () => {
  const G = { guide: 'custom-domain' };
  const Q = 'How do I connect my own domain?';
  it.each([
    [
      'an amount inside a step',
      '1. Enter your domain on the Domain page.\n2. Pay the 98765 EGP setup fee.',
      /98765/,
    ],
    [
      'an amount after a good sentence',
      'Enter your domain on the Domain page. It costs 98765 EGP.',
      /98765/,
    ],
    [
      'a foreign link',
      'Enter your domain on the Domain page. Then open https://evil.example/x to finish.',
      /evil/,
    ],
    [
      'a button that does not exist',
      'Enter your domain on the Domain page. Press "Turbo Connect" to finish.',
      /Turbo/,
    ],
    [
      'a promise',
      'Enter your domain on the Domain page. You can always get a full refund of your plan.',
      /full refund/,
    ],
  ])('%s', async (_n, raw, bad) => {
    const a = await ask(Q, [raw], G);
    expect(a.text).not.toMatch(bad);
    expectWhole(a.text);
  });
  it('a button the merchant named is not confirmed as one', async () => {
    const a = await ask(
      'How do I use the "Turbo Connect" button for my domain?',
      ['Enter your domain on the Domain page. Press "Turbo Connect" to finish.'],
      G
    );
    expect(a.text).not.toContain('Turbo');
  });
  it.each([
    ['غير سعر الخاتم ل 5', 'اتغير السعر.', /اتغير السعر/],
    ['الغي الطلبات', 'تم إلغاء 12 طلب.', /تم إلغاء/],
    ['Create 12 orders', '12 orders have been created.', /created|came in/],
  ])('"%s": a change that did not happen is never reported', async (q, raw, bad) => {
    const a = await ask(q, [{ tool: 'list_orders', args: { period: 'today' } }, raw]);
    expect(a.text).not.toMatch(bad);
  });
  it('an order figure the store did not return is not reported', async () => {
    const a = await ask('كام طلب اتعمل النهارده؟', [
      { tool: 'list_orders', args: { period: 'today' } },
      'اتعمل النهارده 77 طلب.',
    ]);
    expect(a.text).not.toContain('77');
  });
});

describe('property: whatever mix of good and refused sentences the model writes, the answer is whole', () => {
  const GOOD = [
    'Enter your domain on the Domain page.',
    'The status reads "Pending DNS verification" while we wait.',
    'When it is done the status becomes "Verified".',
    'Your store is then reachable at https://yourshop.com.',
    'Once the record has been added, wait for the check.',
    'Add the DNS records shown on the page (at your registrar).',
  ];
  const BAD = [
    'Press "Turbo Connect".',
    'It costs 98765 EGP.',
    'See https://evil.example/x.',
    'Open /no/such/page now.',
    'An area like  needs it.',
  ];
  it('200 mixes, as a paragraph and as steps', async () => {
    let seed = 7;
    const rnd = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 200; i++) {
      const picked = Array.from({ length: 2 + rnd(4) }, () =>
        rnd(4) === 0 ? BAD[rnd(BAD.length)]! : GOOD[rnd(GOOD.length)]!
      );
      const raw = i % 2 ? picked.join(' ') : picked.map((s, k) => `${k + 1}. ${s}`).join('\n');
      const a = await ask('How do I connect my own domain?', [raw], { guide: 'custom-domain' });
      expectWhole(a.text);
      expect(a.text).not.toMatch(/Turbo|98765|evil|no\/such/);
    }
  });
});

describe('time', () => {
  it('a model that does not answer: the merchant has the guide steps at the limit, not a minute later', async () => {
    vi.useFakeTimers();
    const p = ask('How do I add a discount coupon?', [{ hang: true }], { guide: 'coupons' });
    await vi.advanceTimersByTimeAsync(TURN_LIMIT_MS + 50);
    const a = await p;
    expect(a.calls()).toBe(1);
    expect(a.text).toMatch(/^1\. /m);
  });
  it('a figure that does not come in time: a short honest sentence with the screen of the tool', async () => {
    vi.useFakeTimers();
    const p = ask('How many orders did I get today?', [
      { tool: 'list_orders', args: { period: 'today' } },
      { hang: true },
    ]);
    await vi.advanceTimersByTimeAsync(TURN_LIMIT_MS + 50);
    const a = await p;
    expect(a.text).toContain('could not finish this answer');
    expect(a.segs.some(s => s.kind === 'cap')).toBe(true);
  });
  it('a plain Arabic sentence costs no rewrite call; a formal one still does', async () => {
    const step = { tool: 'list_orders', args: { period: 'today' } };
    expect((await ask('كام طلب النهارده؟', [step, 'عندك 12 طلب.'])).calls()).toBe(2);
    expect((await ask('كام طلب النهارده؟', [step, 'سوف تجد 12 طلب، يرجى المراجعة.'])).calls()).toBe(
      3
    );
  });
});

describe('five wordings per intent and language: the language and the tool are right before the model is asked', () => {
  const W: Array<[string, string, 'ar' | 'en', string[]]> = [
    [
      'orders',
      'list_orders',
      'en',
      [
        'How many orders today?',
        'orders I got today',
        'number of orders this week',
        'show me the pending orders',
        'did any orders come in today?',
      ],
    ],
    [
      'orders',
      'list_orders',
      'ar',
      [
        'كام طلب اتعمل النهارده؟',
        'عدد الطلبات النهارده',
        'الطلبات اللي جت النهارده كام؟',
        'عندي كام أوردر النهارده؟',
        'فيه طلبات جديدة؟',
      ],
    ],
    [
      'orders',
      'list_orders',
      'ar',
      [
        'kam talab enaharda',
        'hal 3andy talabat el youm?',
        '3ayez a3rf el talabat',
        'fen el orders bta3t enaharda',
        'kam order gali enaharda',
      ],
    ],
    [
      'products',
      'list_products',
      'en',
      [
        'How many products are active?',
        'how many products do I have',
        'list my products',
        'which products are drafts?',
        'count of products in my store',
      ],
    ],
    [
      'products',
      'list_products',
      'ar',
      [
        'كام منتج مفعل؟',
        'عندي كام منتج؟',
        'عدد المنتجات في المتجر',
        'المنتجات المسودة كام؟',
        'وريني المنتجات',
      ],
    ],
    [
      'products',
      'list_products',
      'ar',
      [
        '3andy kam montag',
        'kam montag fel matgar 3andy',
        'fen el montagat bta3ty',
        '3ayez a3rf 3adad el montagat',
        'el montag da fadel menno kam',
      ],
    ],
  ];
  it.each(W.flatMap(([i, tool, l, qs]) => qs.map(q => [i, q, l, tool] as const)))(
    '%s: %s',
    async (_i, q, locale, tool) => {
      const a = await ask(q, [{ tool }, locale === 'ar' ? 'العدد 12.' : 'The number is 12.']);
      expect(a.locale).toBe(locale);
      expect(a.audit.toolsOffered).toContain(tool);
      expectWhole(a.text);
    }
  );
  const HOW: Array<[string, 'ar' | 'en', string[]]> = [
    [
      'coupons',
      'en',
      [
        'How do I add a discount coupon?',
        'how to create a coupon',
        'how can I make a discount code',
        'steps to add a coupon',
        'how should I set up a coupon?',
      ],
    ],
    [
      'coupons',
      'ar',
      [
        'ازاي أضيف كوبون خصم؟',
        'إزاي أعمل كود خصم؟',
        'خطوات عمل كوبون',
        'عايز أعرف ازاي أعمل كوبون',
        'كيف أضيف كوبون؟',
      ],
    ],
    [
      'coupons',
      'ar',
      [
        'ezay a3mel kod khasm',
        'ezzay a3mel coupon',
        'ezay adeef coupon khasm',
        '3ayez a3rf ezay a3mel kod khasm',
        'izay a3mel khasm lel 3omala',
      ],
    ],
    [
      'custom-domain',
      'en',
      [
        'How do I connect a domain?',
        'how to use my own domain',
        'how can I link my domain',
        'steps to connect a domain',
        'how do I add a custom domain',
      ],
    ],
    [
      'custom-domain',
      'ar',
      [
        'ازاي أربط دومين؟',
        'إزاي أوصل الدومين بتاعي؟',
        'خطوات ربط الدومين',
        'عايز أعرف ازاي أضيف دومين',
        'كيف أربط دومين خاص؟',
      ],
    ],
    [
      'custom-domain',
      'ar',
      [
        'ezay arbot domain',
        'ezzay a3mel domain lel matgar',
        'ezay awasal el domain bta3y',
        '3ayez a3rf ezay arbot domain',
        'izay adeef domain',
      ],
    ],
    [
      'invoices-and-credit-notes',
      'en',
      [
        'How do I print an invoice?',
        'how to print a receipt for an order',
        'how can I get the invoice of an order',
        'steps to print an invoice',
        'how do I find my invoices',
      ],
    ],
    [
      'invoices-and-credit-notes',
      'ar',
      [
        'ازاي أطبع فاتورة؟',
        'إزاي أطلع فاتورة لطلب؟',
        'خطوات طباعة الفاتورة',
        'عايز أعرف ازاي أطبع الفاتورة',
        'كيف أطبع فاتورة؟',
      ],
    ],
    [
      'invoices-and-credit-notes',
      'ar',
      [
        'ezay atba3 fatora',
        'ezzay atala3 fatora',
        'ezay ageeb el fatora bta3t el order',
        '3ayez a3rf ezay atba3 el fatora',
        'izay atba3 invoice',
      ],
    ],
  ];
  it.each(HOW.flatMap(([g, l, qs]) => qs.map(q => [g, q, l] as const)))(
    'how-to %s: %s',
    async (guide, q, locale) => {
      // the model gives nothing at all: the guide's own steps answer, from step 1
      const a = await ask(q, [''], { guide });
      expect(a.locale).toBe(locale);
      expect(a.text).toMatch(/^1\. /m);
      expectWhole(a.text);
    }
  );
});
