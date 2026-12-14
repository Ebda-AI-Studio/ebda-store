import { describe, expect, it } from 'vitest';
import { WorkersAiProvider, type AiBinding } from '@ebda/shared/smart-layer';
import {
  ARABIC_SHARE_MIN,
  arabicShare,
  guardAssistantAi,
  hasEmptySlot,
  isWrongArabicLanguage,
  isWrongEnglishLanguage,
  questionPart,
} from '../src/smart-layer/ai-guard';

// The Arabic "empty answer" defect (live 2026-12-01, QA store Amelia) on workerd: the REAL engine provider (WorkersAiProvider, which builds the
// wire request the vendored loop sends) over the guarded binding, with only the Workers AI binding stubbed. The full storeAdapter + runTurn path
// (tools, rails, status) is asserted in tests/unit/assistant-ai-guard.test.ts: the whole adapter graph (Sentry, pg) does not load in this lane.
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

const GLM = '@cf/zai-org/glm-5.3';
/** What replaces a reply that failed twice (empty, wrong language, empty slot): ai-guard.ts `fallbackReply`. */
const FALLBACK_SENTENCE = /مقدرتش|I could not/;
const AR = [{ role: 'user' as const, content: 'ازاي اضيف منتج جديد في المتجر؟' }];
const req = { system: 'sys', messages: AR, tools: [], maxTokens: 700, model: GLM };

describe('assistant model guard on workerd', () => {
  it('(a) an Arabic question: the request to the model carries an explicit reasoning effort and a real cap, and the Arabic answer comes back', async () => {
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        return thinksTooMuch(i)
          ? emptyReply(i.max_tokens as number)
          : textReply('تقدر تضيف منتج جديد من صفحة المنتجات.');
      },
    };
    const r = await new WorkersAiProvider(
      guardAssistantAi(ai, () => undefined),
      GLM
    ).complete(req);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.reasoning_effort).toBe('low');
    expect(sent[0]!.max_tokens as number).toBeGreaterThanOrEqual(1200);
    expect(r.text).toContain('تضيف منتج جديد');
  });

  it('(b) an empty reply: ONE retry that changes the request, then the empty result is returned (the engine renders it as a failure); logged without any message body; both attempts counted', async () => {
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        return emptyReply(i.max_tokens as number);
      },
    };
    const logs: Array<Record<string, unknown>> = [];
    const r = await new WorkersAiProvider(
      guardAssistantAi(ai, f => logs.push(f)),
      GLM
    ).complete({ ...req, messages: [{ role: 'user', content: 'سر الرسالة دي' }] });
    expect(r.text).toMatch(FALLBACK_SENTENCE); // never an empty reply: a plain sentence in the question's language
    expect(r.toolCalls).toBeUndefined();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.max_tokens as number).toBeGreaterThan(sent[0]!.max_tokens as number);
    expect(r.usage.outputTokens).toBe(1200 + 4000); // both attempts are billed and must reach the quota meter
    expect(logs.map(l => l.attempt)).toEqual([1, 2]);
    expect(logs[0]).toMatchObject({
      model: GLM,
      locale: 'ar',
      reasoningEffort: 'low',
      maxTokens: 1200,
      outputTokens: 1200,
      truncated: true,
    });
    expect(JSON.stringify(logs)).not.toContain('سر الرسالة');
  });

  it('(b2) an empty first reply recovered by the retry; a non-GLM model keeps its own cap on the first call and doubles it on the retry', async () => {
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        return sent.length === 1 ? emptyReply(i.max_tokens as number) : textReply('تمام');
      },
    };
    const r = await new WorkersAiProvider(
      guardAssistantAi(ai, () => undefined),
      '@cf/google/gemma-4-26b-a4b-it'
    ).complete({ ...req, model: undefined, maxTokens: 60 });
    expect(r.text).toBe('تمام');
    expect(sent[0]!.max_tokens).toBe(60);
    expect(sent[0]!.reasoning_effort).toBeUndefined();
    expect(sent[1]!.max_tokens).toBe(120);
  });

  it('(c) a tool-calling reply is never mistaken for an empty one (no retry)', async () => {
    let calls = 0;
    const ai: AiBinding = {
      run: async () => {
        calls++;
        return toolReply('get_analytics', {});
      },
    };
    const r = await new WorkersAiProvider(
      guardAssistantAi(ai, () => undefined),
      GLM
    ).complete(req);
    expect(calls).toBe(1);
    expect(r.toolCalls?.[0]?.name).toBe('get_analytics');
  });

  it('(d) at most ONE retry per turn: a second empty call on the same guard is not retried, and a first-attempt cap stays modest', async () => {
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        return emptyReply(i.max_tokens as number);
      },
    };
    const guard = guardAssistantAi(ai, () => undefined); // one guard = one turn (storeAdapter is built per request)
    const p = new WorkersAiProvider(guard, GLM);
    await p.complete(req); // empty -> its one retry (2 calls)
    await p.complete(req); // empty again -> NO retry (1 call)
    await p.complete(req);
    expect(sent.map(s => s.max_tokens)).toEqual([1200, 4000, 1200, 1200]);
  });

  it('(e) the retry is recorded in usage: the returned usage is the sum of both attempts', async () => {
    let n = 0;
    const ai: AiBinding = {
      run: async (_m, i) => {
        n++;
        return n === 1 ? emptyReply(i.max_tokens as number) : textReply('تمام');
      },
    };
    const r = await new WorkersAiProvider(
      guardAssistantAi(ai, () => undefined),
      GLM
    ).complete(req);
    expect(r.usage).toEqual({ inputTokens: 200, outputTokens: 1200 + 40 });
  });
});

const sysOf = (i: Sent): string =>
  (i.messages as Array<{ role: string; content: string }>).find(m => m.role === 'system')!.content;
const EN_ANSWER =
  'You can add a new product from the Products page, then press Save to publish it.';
const AR_ANSWER = 'تقدر تضيف منتج جديد من صفحة المنتجات وبعدين تدوس حفظ.';

describe('assistant reply language on workerd (language of the last user message)', () => {
  it('(f) an Arabic question: the model call carries the Egyptian-Arabic instruction; an English question gets the English one', async () => {
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        return textReply(sent.length === 1 ? AR_ANSWER : EN_ANSWER);
      },
    };
    const g = guardAssistantAi(
      ai,
      () => undefined,
      () => undefined
    );
    await new WorkersAiProvider(g, GLM).complete(req);
    await new WorkersAiProvider(g, GLM).complete({
      ...req,
      messages: [{ role: 'user', content: 'how do I add a product?' }],
    });
    expect(sysOf(sent[0]!)).toContain('Egyptian Arabic');
    expect(sysOf(sent[1]!)).toContain('in English');
    expect(sysOf(sent[1]!)).not.toContain('Egyptian Arabic');
  });

  it('(g) English answer to an Arabic question: ONE regenerate with the strict instruction; still English -> a FAILURE (empty), never the English text; both attempts billed', async () => {
    const sent: Sent[] = [];
    const logs: Array<Record<string, unknown>> = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        return textReply(EN_ANSWER);
      },
    };
    const r = await new WorkersAiProvider(
      guardAssistantAi(
        ai,
        () => undefined,
        f => logs.push(f)
      ),
      GLM
    ).complete(req);
    expect(sent).toHaveLength(2);
    expect(sysOf(sent[1]!)).toContain('REPLY LANGUAGE (CRITICAL)');
    expect(sysOf(sent[0]!)).not.toContain('REPLY LANGUAGE (CRITICAL)');
    expect(r.text).toMatch(FALLBACK_SENTENCE); // never an empty reply: a plain sentence in the question's language
    expect(r.toolCalls).toBeUndefined();
    expect(r.usage.inputTokens).toBe(200);
    expect(r.usage.outputTokens).toBe(80);
    expect(logs.map(l => l.outcome)).toEqual(['regenerate', 'failed']);
    expect(JSON.stringify(logs)).not.toContain('product');
  });

  it('(g2) English first, Arabic on the regenerate: the Arabic answer is returned; the turn has only ONE regenerate', async () => {
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        return textReply(sent.length === 2 ? AR_ANSWER : EN_ANSWER);
      },
    };
    const g = guardAssistantAi(
      ai,
      () => undefined,
      () => undefined
    );
    const p = new WorkersAiProvider(g, GLM);
    const r = await p.complete(req);
    expect(r.text).toBe(AR_ANSWER);
    expect(sent).toHaveLength(2);
    const r2 = await p.complete(req); // English again on the same turn: the regenerate is spent -> failure without a third call
    expect(r2.text).toMatch(FALLBACK_SENTENCE);
    expect(sent).toHaveLength(3);
  });

  it('(h) the language check measures LETTERS only: Latin tool names, digits, code and citations in an Arabic answer pass; the JSON classifier is never touched', async () => {
    expect(ARABIC_SHARE_MIN).toBe(0.5);
    expect(
      isWrongArabicLanguage(
        'افتح صفحة `shipping` وغيّر الرسوم إلى 45 جنيه [[cap:shipping.zones-rates]] من Dashboard'
      )
    ).toBe(false);
    expect(isWrongArabicLanguage(EN_ANSWER)).toBe(true);
    expect(isWrongArabicLanguage('OK')).toBe(false); // under MIN_LETTERS: not judged
    expect(arabicShare('[[cap:a.b]] https://x.y 123').share).toBe(1);
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        return textReply('{"inScope":true,"abuse":false,"injection":false}');
      },
    };
    const r = await new WorkersAiProvider(
      guardAssistantAi(
        ai,
        () => undefined,
        () => undefined
      ),
      '@cf/google/gemma-4-26b-a4b-it'
    ).complete({
      system: 'Classify the merchant message. Reply with JSON only: {"inScope":boolean}.',
      messages: AR,
      tools: [],
      maxTokens: 60,
    });
    expect(r.text).toContain('inScope');
    expect(sent).toHaveLength(1);
    expect(sysOf(sent[0]!)).not.toContain('REPLY LANGUAGE');
  });
});

describe('non-GLM empty completion on max_tokens 0 (store#1242 follow-up) on workerd', () => {
  it('(i) a non-reasoning model that returned empty on max_tokens 0 gets ONE retry with a REAL cap, then the failure path', async () => {
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        // a zero cap yields an empty completion on any model; a positive cap answers
        return (i.max_tokens as number) > 0 ? textReply(AR_ANSWER) : emptyReply(0);
      },
    };
    const r = await new WorkersAiProvider(
      guardAssistantAi(
        ai,
        () => undefined,
        () => undefined
      ),
      '@cf/mistral/mistral-small-3.1-24b-instruct'
    ).complete({ ...req, model: undefined, maxTokens: 0 });
    expect(sent.map(s => s.max_tokens as number)).toHaveLength(2);
    expect(sent[0]!.max_tokens).toBe(0);
    expect(sent[1]!.max_tokens as number).toBeGreaterThan(0);
    expect(r.text).toBe(AR_ANSWER);

    // still empty after the retry -> returned empty (the engine renders its failure message), and no third call
    const sent2: Sent[] = [];
    const never: AiBinding = {
      run: async (_m, i) => {
        sent2.push(i);
        return emptyReply(0);
      },
    };
    const r2 = await new WorkersAiProvider(
      guardAssistantAi(
        never,
        () => undefined,
        () => undefined
      ),
      '@cf/mistral/mistral-small-3.1-24b-instruct'
    ).complete({ ...req, model: undefined, maxTokens: 0 });
    expect(sent2).toHaveLength(2);
    expect(r2.text).toMatch(FALLBACK_SENTENCE);
  });
});

describe('English question answered in Arabic (live 2026-12-01 regression) on workerd', () => {
  const EN_Q = 'How do I change my shipping price?';
  // the engine appends Arabic help excerpts and screen titles AFTER the question: they must not decide the language
  const composed = `${EN_Q}\nHelp articles (cite with [[help:shipping]]):\n[shipping] الشحن\nحدد مناطق الشحن ورسومه\nScreens you may cite with [[cap:shipping.zones-rates]]:\nshipping.zones-rates: مناطق واسعار الشحن`;
  const enReq = { ...req, messages: [{ role: 'user' as const, content: composed }] };

  it('(j) the language comes from the question, not from Arabic context appended after it', async () => {
    expect(questionPart(composed)).toBe(EN_Q);
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        return textReply(EN_ANSWER);
      },
    };
    const r = await new WorkersAiProvider(
      guardAssistantAi(
        ai,
        () => undefined,
        () => undefined
      ),
      GLM
    ).complete(enReq);
    expect(r.text).toBe(EN_ANSWER);
    expect(sent).toHaveLength(1);
    expect(sysOf(sent[0]!)).toContain('in English');
    expect(sysOf(sent[0]!)).not.toContain('Egyptian Arabic (العامية المصرية), the language');
  });

  it('(k) an Arabic answer to an English question: ONE regenerate with the strict English rule; still Arabic -> failure (never shipped)', async () => {
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        return textReply(AR_ANSWER);
      },
    };
    const r = await new WorkersAiProvider(
      guardAssistantAi(
        ai,
        () => undefined,
        () => undefined
      ),
      GLM
    ).complete(enReq);
    expect(sent).toHaveLength(2);
    expect(sysOf(sent[1]!)).toContain('Answer ONLY in English');
    expect(r.text).toMatch(FALLBACK_SENTENCE); // never an empty reply: a plain sentence in the question's language

    let n = 0;
    const recovers: AiBinding = {
      run: async () => textReply(++n === 1 ? AR_ANSWER : EN_ANSWER),
    };
    const r2 = await new WorkersAiProvider(
      guardAssistantAi(
        recovers,
        () => undefined,
        () => undefined
      ),
      GLM
    ).complete(enReq);
    expect(r2.text).toBe(EN_ANSWER);
  });

  it('(l) the turn locale given by the route wins, the mirror validator is letters-only, and Arabic still gets Arabic', async () => {
    expect(isWrongEnglishLanguage(AR_ANSWER)).toBe(true);
    expect(isWrongEnglishLanguage(EN_ANSWER)).toBe(false);
    expect(isWrongEnglishLanguage('Open `shipping` and set 45 EGP [[cap:a.b]]')).toBe(false);
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        return textReply(AR_ANSWER);
      },
    };
    // an Arabic UI-locale composed message but the route decided 'en' from the question
    await new WorkersAiProvider(
      guardAssistantAi(
        ai,
        () => undefined,
        () => undefined,
        'en'
      ),
      GLM
    ).complete({ ...req, messages: [{ role: 'user', content: 'ازاز؟' }] });
    expect(sysOf(sent[0]!)).toContain('in English');
    // Arabic question, Arabic answer: one call, answer kept
    const sent2: Sent[] = [];
    const ar: AiBinding = {
      run: async (_m, i) => {
        sent2.push(i);
        return textReply(AR_ANSWER);
      },
    };
    const r = await new WorkersAiProvider(
      guardAssistantAi(
        ar,
        () => undefined,
        () => undefined
      ),
      GLM
    ).complete(req);
    expect(sent2).toHaveLength(1);
    expect(r.text).toBe(AR_ANSWER);
    expect(sysOf(sent2[0]!)).toContain('ANSWER STYLE');
  });
});

describe('empty interpolation slot and shipping-price routing on workerd (live 2026-12-02, Amelia)', () => {
  const HOLE = 'An area like  needs its own entry in the area rates table.';
  const FILLED = 'An area like New Cairo needs its own entry in the area rates table.';
  const EN_Q = 'How do I change my shipping price?';
  const enReq = { ...req, messages: [{ role: 'user' as const, content: EN_Q }] };
  const guard = (ai: AiBinding, logs: Array<Record<string, unknown>> = []) =>
    new WorkersAiProvider(
      guardAssistantAi(
        ai,
        () => undefined,
        f => logs.push(f),
        'en'
      ),
      GLM
    );

  it('(m) hasEmptySlot sees a gap after a lead-in, empty quotes / bold / brackets, unfilled templates and stringified undefined; real text, code and citations pass', () => {
    for (const bad of [
      HOLE,
      'The area "" has its own fee.',
      'Edit **** in the table.',
      'Add the area () first.',
      'Set {{area}} to 40 EGP.',
      'Set ${area} to 40 EGP.',
      'The fee for undefined is 40 EGP.',
      'منطقة زي  محتاجة صف خاص.',
    ])
      expect(hasEmptySlot(bad), bad).toBe(true);
    for (const ok of [
      FILLED,
      'The fee for Nasr City is 45.5 EGP, see [[cap:shipping.zones-rates]] and [the table](/shipping).',
      'Type `""` for an empty value; use ```\n{{x}}\n``` as a template.',
      'ازاي تضيف منطقة جديدة؟ افتح صفحة الشحن واضغط إضافة.',
    ])
      expect(hasEmptySlot(ok), ok).toBe(false);
  });

  it('(n) an answer with an empty slot: ONE regenerate carrying the slot rule; the filled answer is returned and both attempts are billed', async () => {
    const sent: Sent[] = [];
    const logs: Array<Record<string, unknown>> = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        return textReply(sent.length === 1 ? HOLE : FILLED);
      },
    };
    const r = await guard(ai, logs).complete(enReq);
    expect(sent).toHaveLength(2);
    expect(sysOf(sent[1]!)).toContain('ANSWER SLOT');
    expect(sysOf(sent[0]!)).not.toContain('ANSWER SLOT');
    expect(r.text).toBe(FILLED);
    expect(r.usage.outputTokens).toBe(80);
    expect(logs.map(l => l.outcome)).toEqual(['regenerate']);
  });

  it('(o) an empty slot that survives the regenerate is a FAILURE (empty), never shipped', async () => {
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        return textReply(HOLE);
      },
    };
    const r = await guard(ai).complete(enReq);
    expect(sent).toHaveLength(2);
    expect(r.text).toMatch(FALLBACK_SENTENCE); // never an empty reply: a plain sentence in the question's language
    expect(r.toolCalls).toBeUndefined();
  });

  it('(p) a clean answer is one call with no slot rule; every answer call tells the model to quote delivery_rates for a shipping price and never to leave a slot empty', async () => {
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        return textReply(FILLED);
      },
    };
    const r = await guard(ai).complete(enReq);
    expect(sent).toHaveLength(1);
    expect(r.text).toBe(FILLED);
    const sys = sysOf(sent[0]!);
    expect(sys).toContain('call the `delivery_rates` tool first and quote the real fee');
    expect(sys).toContain('never answer a shipping price question with only a pointer to a page');
    expect(sys).toContain('Never leave a name or value slot empty');
    expect(sys).not.toContain('ANSWER SLOT');
  });
});

describe('round 2 on workerd: a whole, plain answer', () => {
  it('adjacent bold spans are not an empty slot; the answer ships once without markup', async () => {
    const sent: Sent[] = [];
    const ai: AiBinding = {
      run: async (_m, i) => {
        sent.push(i);
        return textReply('1. Open **Coupons** **Create coupon**.\n2. Press **Save**.');
      },
    };
    const g = guardAssistantAi(
      ai,
      () => undefined,
      () => undefined,
      'en'
    );
    const r = await new WorkersAiProvider(g, GLM).complete({
      system: 'sys',
      messages: [{ role: 'user', content: 'How do I add a discount coupon?' }],
      tools: [],
      maxTokens: 700,
      model: GLM,
    });
    expect(sent).toHaveLength(1);
    expect(r.text).toBe('1. Open Coupons Create coupon.\n2. Press Save.');
    expect(hasEmptySlot('Open **Coupons** **Create**.')).toBe(false);
    expect(hasEmptySlot('Use the code **** at checkout.')).toBe(true);
  });
});
