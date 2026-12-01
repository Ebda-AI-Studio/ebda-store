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

async function engine(ai: AiBinding, read?: (...a: unknown[]) => Promise<unknown>) {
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
    ...(read ? { tools: { read: read as never } } : {}),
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
