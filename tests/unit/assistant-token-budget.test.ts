/**
 * COST-LIMITS-1216 (1): the assistant's daily OUTPUT-token budget is checked before EVERY model call (regenerates and retries included), failed calls are
 * charged and recorded, and the cap gives a friendly message with an upgrade chip. A stub AI binding counts the real calls: with the meter check
 * removed from `runInTime` (ai-guard.ts) the "no model call past the cap" cases fail.
 */
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ used: 0, throws: false }));
vi.mock('@ebda/database', () => ({
  prisma: {
    aiUsage: {
      aggregate: vi.fn(async () => {
        if (h.throws) throw new Error('db down');
        return { _sum: { outputTokens: h.used } };
      }),
    },
  },
}));

import {
  assistantOutputToday,
  dailyOutputCap,
  LEDGER_READ_FAILED_ALLOWANCE_TOKENS,
  capSegments,
  CAP_TEXT,
  STEPS_TEXT,
  FAILED_CALL_TOKENS,
  MAX_MODEL_CALLS_PER_TURN,
  newTurnMeter,
} from '../../apps/api/src/smart-layer/token-budget';
import { guardAssistantAi } from '../../apps/api/src/smart-layer/ai-guard';

const reply = (content: string, out: number) => ({
  choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 50, completion_tokens: out },
});
const ASK = { messages: [{ role: 'user', content: 'how many orders today' }], max_tokens: 700 };

describe('turn meter', () => {
  it('refuses the call that would start past the daily cap, not only the first', () => {
    const m = newTurnMeter(199_000, 200_000, 8);
    m.before();
    m.add(1_500); // 200,500 used now
    expect(() => m.before()).toThrow(/tokens/);
    expect(m.capHit).toBe(true);
  });
  it('already over the cap at the start of the turn is exhausted', () => {
    expect(newTurnMeter(200_000, 200_000).exhausted).toBe(true);
    expect(newTurnMeter(199_999, 200_000).exhausted).toBe(false);
  });
  it('the per-turn call cap is the 7 loop calls + the classifier', () => {
    expect(MAX_MODEL_CALLS_PER_TURN).toBe(8);
    const m = newTurnMeter(0, 1e9, MAX_MODEL_CALLS_PER_TURN);
    for (let i = 0; i < MAX_MODEL_CALLS_PER_TURN; i++) m.before();
    expect(() => m.before()).toThrow(/calls/);
  });
  it('a failed call is charged a flat amount and counted for the ledger', () => {
    const m = newTurnMeter(0, 1_000);
    m.failed();
    m.failed();
    expect(m.failedTokens).toBe(2 * FAILED_CALL_TOKENS);
    expect(m.exhausted).toBe(true);
  });
});

describe('model guard with the meter', () => {
  it('no model call is made once the day is used up; the route shows the cap sentence', async () => {
    const run = vi.fn(async () => reply('You have 12 orders today across the store.', 40));
    const meter = newTurnMeter(200_000);
    const ai = guardAssistantAi({ run } as never, undefined, undefined, 'en', undefined, meter);
    const out = (await ai.run('m', ASK as never)) as {
      choices: Array<{ message: { content: string } }>;
    };
    expect(run).not.toHaveBeenCalled();
    expect(out.choices[0]!.message.content).not.toContain('12 orders'); // the plain could-not-answer sentence; the route swaps it for the cap sentence
    expect(meter.hasAnswer).toBe(false);
    expect(meter.capHit).toBe(true);
  });
  it('spend of one call stops the next: the second call is refused when the first used the rest', async () => {
    const run = vi.fn(async () => reply('You have 12 orders today across the store.', 600));
    const meter = newTurnMeter(199_500, 200_000);
    const ai = guardAssistantAi({ run } as never, undefined, undefined, 'en', undefined, meter);
    await ai.run('m', ASK as never);
    await ai.run('m', ASK as never);
    expect(run).toHaveBeenCalledTimes(1);
    expect(meter.capHit).toBe(true);
  });
  it('an empty reply retry counts as a call: with 1 call left, the retry is not made', async () => {
    const run = vi.fn(async () => reply('', 700));
    const meter = newTurnMeter(0, 1e9, 1);
    const ai = guardAssistantAi({ run } as never, undefined, undefined, 'en', undefined, meter);
    await ai.run('m', ASK as never);
    expect(run).toHaveBeenCalledTimes(1);
    expect(meter.capHit).toBe(true);
  });
  it('a model call that throws is charged and recorded as failed', async () => {
    const run = vi.fn(async () => {
      throw new Error('workers ai down');
    });
    const meter = newTurnMeter(0, 1e9);
    const ai = guardAssistantAi({ run } as never, undefined, undefined, 'en', undefined, meter);
    await expect(ai.run('m', ASK as never)).rejects.toThrow('workers ai down');
    expect(meter.failedTokens).toBe(FAILED_CALL_TOKENS);
  });
  it('without a meter nothing changes (other callers of the guard)', async () => {
    const run = vi.fn(async () => reply('You have 12 orders today across the store.', 40));
    const ai = guardAssistantAi({ run } as never, undefined, undefined, 'en');
    await ai.run('m', ASK as never);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('day usage and the cap message', () => {
  it('reads the assistant output tokens of today; a read error leaves only a small fixed allowance, never zero usage', async () => {
    h.used = 123;
    expect(await assistantOutputToday('s1')).toBe(123);
    h.throws = true;
    expect(await assistantOutputToday('s1')).toBe(
      dailyOutputCap() - LEDGER_READ_FAILED_ALLOWANCE_TOKENS
    );
    h.throws = false;
  });
  it('the message is friendly in both languages and promises no upgrade (no plan raises this cap today)', () => {
    for (const l of ['en', 'ar'] as const) {
      const seg = capSegments(l, 'tokens');
      expect(seg).toEqual([{ kind: 'text', text: CAP_TEXT[l] }]);
      expect(seg.some(s => s.kind === 'cap')).toBe(false);
    }
    expect(CAP_TEXT.en).not.toMatch(/plan|upgrade|higher/i);
    expect(CAP_TEXT.ar).not.toMatch(/الباقات|ترقية/);
  });
  it('the per-turn step limit has its own sentence, not the daily one', () => {
    expect(capSegments('en', 'calls')[0]).toMatchObject({ text: STEPS_TEXT.en });
    expect(STEPS_TEXT.en).not.toMatch(/tomorrow|daily/i);
  });
});

describe('wiring', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const read = (p: string): string => require('node:fs').readFileSync(p, 'utf8');
  it('the guard asks the meter inside runInTime, before ai.run', () => {
    const src = read('apps/api/src/smart-layer/ai-guard.ts');
    const body = src.slice(src.indexOf('const runInTime'));
    expect(body.indexOf('meter?.before()')).toBeGreaterThan(-1);
    expect(body.indexOf('meter?.before()')).toBeLessThan(body.indexOf('ai.run(model, inputs)'));
  });
  it('the route opens the meter before the engine and the adapter hands it to the guard', () => {
    const route = read('apps/api/src/routes/assistant.routes.ts');
    expect(route.indexOf('openTurnMeter(')).toBeLessThan(route.indexOf('await runTurn('));
    expect(read('apps/api/src/smart-layer/adapter.ts')).toContain('d.meter');
  });
});
