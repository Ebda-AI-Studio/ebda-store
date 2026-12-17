/**
 * COST-LIMITS-1216 review follow-ups on the assistant cap:
 *  - the assistant's own usage must not use up the OTHER AI features' daily budget (checkBudget leaves feature 'assistant' out);
 *  - a refused retry or regenerate keeps the first answer AND its billed tokens;
 *  - the turn's step limit and the daily limit are told apart; a finished answer is never replaced.
 */
import { describe, expect, it, vi } from 'vitest';

type Row = { storeId: string; feature: string; inputTokens: number; outputTokens: number };
const h = vi.hoisted(() => ({ rows: [] as Row[] }));

vi.mock('@ebda/database', () => ({
  prisma: {
    aiUsage: {
      // evaluates the where the code sends, like the real table would
      aggregate: vi.fn(
        async ({ where }: { where: { storeId: string; feature?: string | { not: string } } }) => {
          const rows = h.rows.filter(r => {
            if (r.storeId !== where.storeId) return false;
            const f = where.feature;
            if (typeof f === 'string') return r.feature === f;
            if (f && 'not' in f) return r.feature !== f.not;
            return true;
          });
          return {
            _sum: {
              inputTokens: rows.reduce((n, r) => n + r.inputTokens, 0),
              outputTokens: rows.reduce((n, r) => n + r.outputTokens, 0),
            },
          };
        }
      ),
    },
  },
}));
vi.mock('@api/lib/ai-quota', () => ({
  assertAiQuota: vi.fn(),
  storeAiCapFactor: vi.fn(async () => 1),
}));

import { config } from '@api/config';
import { checkBudget } from '@api/services/ai.service';
import { assistantOutputToday, newTurnMeter } from '@api/smart-layer/token-budget';
import { guardAssistantAi } from '@api/smart-layer/ai-guard';

describe('the assistant cap does not stop the store`s other AI', () => {
  it('assistant usage at the cap: another AI feature is still allowed; the assistant itself is at its cap', async () => {
    h.rows = [
      {
        storeId: 'a',
        feature: 'assistant',
        inputTokens: 90_000,
        outputTokens: config.aiDailyTokenBudgetPerStore,
      },
    ];
    await expect(checkBudget('a')).resolves.toBeUndefined();
    expect(await assistantOutputToday('a')).toBeGreaterThanOrEqual(
      config.aiDailyTokenBudgetPerStore
    );
    expect(newTurnMeter(await assistantOutputToday('a')).exhausted).toBe(true);
  });
  it('other AI features still hit their own budget, and a second store is unaffected', async () => {
    h.rows = [
      {
        storeId: 'a',
        feature: 'translate',
        inputTokens: 1,
        outputTokens: config.aiDailyTokenBudgetPerStore,
      },
      { storeId: 'b', feature: 'assistant', inputTokens: 5, outputTokens: 5 },
    ];
    await expect(checkBudget('a')).rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
    await expect(checkBudget('b')).resolves.toBeUndefined();
    expect(newTurnMeter(await assistantOutputToday('b')).exhausted).toBe(false);
  });
});

const reply = (content: string, out: number) => ({
  choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 50, completion_tokens: out },
});
const ASK = { messages: [{ role: 'user', content: 'how many orders today' }], max_tokens: 700 };
const outTokens = (r: unknown): number =>
  (r as { usage: { completion_tokens: number } }).usage.completion_tokens;

describe('a refused follow-up call keeps the answer and its billed tokens', () => {
  it('regenerate refused (wrong-language first answer, no calls left): the usable first answer is not lost, billed tokens ride along', async () => {
    // an Arabic question answered in English is regenerated once; the meter allows only the first call
    const run = vi.fn(async () =>
      reply('Hello there, this is an English answer for the store.', 321)
    );
    const meter = newTurnMeter(0, 1e9, 1);
    const ai = guardAssistantAi({ run } as never, undefined, undefined, 'ar', undefined, meter);
    const out = await ai.run('m', ASK as never);
    expect(run).toHaveBeenCalledTimes(1);
    expect(meter.capHit).toBe(true);
    // the first call's tokens are in the returned usage (the engine records them), not dropped
    expect(outTokens(out)).toBeGreaterThanOrEqual(321);
  });
  it('empty-reply retry refused: the billed first reply is returned with its usage, not a zero-usage failure', async () => {
    const run = vi.fn(async () => reply('', 700));
    const meter = newTurnMeter(0, 1e9, 1);
    const ai = guardAssistantAi({ run } as never, undefined, undefined, 'en', undefined, meter);
    const out = await ai.run('m', ASK as never);
    expect(run).toHaveBeenCalledTimes(1);
    expect(outTokens(out)).toBeGreaterThanOrEqual(700);
  });
  it('a finished answer is remembered, so the route never replaces it with the cap sentence', async () => {
    const run = vi.fn(async () => reply('You have 12 orders today across the store.', 40));
    const meter = newTurnMeter(0, 1e9, 1);
    const ai = guardAssistantAi({ run } as never, undefined, undefined, 'en', undefined, meter);
    await ai.run('m', ASK as never);
    expect(meter.hasAnswer).toBe(true);
    await ai.run('m', ASK as never); // second call refused: step limit
    expect(meter.capHit).toBe(true);
    expect(meter.capKind).toBe('calls');
    expect(meter.hasAnswer).toBe(true);
  });
  it('a scope-classifier reply is NOT an answer: a refused next call still shows the cap sentence', async () => {
    const run = vi.fn(async () => reply('{"inScope":true,"confidence":0.9}', 20));
    const meter = newTurnMeter(0, 1e9, 1);
    const ai = guardAssistantAi({ run } as never, undefined, undefined, 'en', undefined, meter);
    await ai.run('m', {
      messages: [
        { role: 'system', content: 'Classify. Reply with JSON only.' },
        { role: 'user', content: 'how many orders today' },
      ],
      max_tokens: 60,
    } as never);
    await ai.run('m', ASK as never); // the answer call: refused, step limit
    expect(meter.capHit).toBe(true);
    expect(meter.hasAnswer).toBe(false);
  });
  it('a wrong-language first answer whose regenerate is refused is not an answer either', async () => {
    const run = vi.fn(async () =>
      reply('Hello there, this is an English answer for the store.', 50)
    );
    const meter = newTurnMeter(0, 1e9, 1);
    const ai = guardAssistantAi({ run } as never, undefined, undefined, 'ar', undefined, meter);
    await ai.run('m', ASK as never);
    expect(meter.capHit).toBe(true);
    expect(meter.hasAnswer).toBe(false);
  });
  it('the day limit and the step limit are told apart', () => {
    const day = newTurnMeter(10, 10, 8);
    expect(() => day.before()).toThrow();
    expect(day.capKind).toBe('tokens');
    const steps = newTurnMeter(0, 1e9, 0);
    expect(() => steps.before()).toThrow();
    expect(steps.capKind).toBe('calls');
  });
});

describe('route wiring', () => {
  it('replaces the answer only when none was delivered, and picks the sentence by the limit', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const src: string = require('node:fs').readFileSync(
      'apps/api/src/routes/assistant.routes.ts',
      'utf8'
    );
    expect(src).toContain('meter.capHit && !meter.hasAnswer');
    expect(src).toContain('meter.capKind');
  });
});

describe('tokens the engine did not record still reach the daily budget', () => {
  it('a classifier-only turn (the engine made no counted call) records what the classifier was billed', async () => {
    const { unrecordedOutput } = await import('@api/smart-layer/token-budget');
    const meter = newTurnMeter(0);
    meter.before();
    meter.add(37);
    expect(unrecordedOutput(meter, { inputTokens: 0, outputTokens: 0, modelCalls: 0 })).toBe(37);
  });
  it('an answered turn: the engine adds the classifier`s tokens to its own figure, so nothing is counted twice', async () => {
    const { unrecordedOutput } = await import('@api/smart-layer/token-budget');
    const meter = newTurnMeter(0);
    meter.before();
    meter.add(20); // classifier
    meter.before();
    meter.add(100); // answer
    // the engine's usage already holds both (classifier tokens are added without counting a call)
    expect(unrecordedOutput(meter, { inputTokens: 5, outputTokens: 120, modelCalls: 1 })).toBe(0);
  });
  it('a figure the engine missed is added: its usage short of what the meter billed', async () => {
    const { unrecordedOutput } = await import('@api/smart-layer/token-budget');
    const meter = newTurnMeter(0);
    meter.before();
    meter.add(120);
    expect(unrecordedOutput(meter, { inputTokens: 5, outputTokens: 100, modelCalls: 1 })).toBe(20);
  });
});
// The route wiring (also when the turn throws) is tested in assistant-route.test.ts against the ledger.
