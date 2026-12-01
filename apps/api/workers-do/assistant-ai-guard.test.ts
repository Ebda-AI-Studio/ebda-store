import { describe, expect, it } from 'vitest';
import { WorkersAiProvider, type AiBinding } from '@ebda/shared/smart-layer';
import { guardAssistantAi } from '../src/smart-layer/ai-guard';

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
    expect(r.text).toBeUndefined();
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
