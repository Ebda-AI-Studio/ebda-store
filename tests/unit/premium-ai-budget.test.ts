import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearCfBindings, runWithWaitUntil, setCfBindings } from '../../apps/api/src/cf/bindings';
import { admitPremiumAttempt, type PremiumClaim } from '../../apps/api/src/lib/ai/premium-budget';
import { guardAssistantAi } from '../../apps/api/src/smart-layer/ai-guard';
import { newTurnMeter } from '../../apps/api/src/smart-layer/token-budget';

const model = '@cf/zai-org/glm-5.3';
const input = {
  messages: [{ role: 'user', content: 'What is the order status?' }],
  max_tokens: 1200,
};
const bind = (claim: (request: PremiumClaim) => Promise<boolean>) => {
  const idFromName = vi.fn((x: string) => x);
  setCfBindings({ PREMIUM_AI_BUDGET: { idFromName, get: () => ({ claim: claim as never }) } });
  return idFromName;
};
const configure = (mode: string) => {
  vi.stubEnv('STORE_PREMIUM_AI_BUDGET_MODE', mode);
  vi.stubEnv('STORE_PREMIUM_AI_PLATFORM_DAILY_MILLI_NEURONS', '20000000000');
  vi.stubEnv('STORE_PREMIUM_AI_STORE_DAILY_MILLI_NEURONS', '2000000000');
};

afterEach(() => {
  clearCfBindings();
  vi.unstubAllEnvs();
});

describe('store premium AI admission before provider dispatch', () => {
  it('keeps the default dark, and leaves allowlisted existing helpers on their own lane', async () => {
    const claim = vi.fn();
    bind(claim);
    vi.stubEnv('STORE_PREMIUM_AI_BUDGET_MODE', undefined);
    expect(await admitPremiumAttempt('store', model, input)).toEqual({
      allowed: true,
      inputs: input,
    });
    configure('enforce');
    expect(await admitPremiumAttempt('store', '@cf/google/gemma-4-26b-a4b-it', input)).toEqual({
      allowed: true,
      inputs: input,
    });
    expect(claim).not.toHaveBeenCalled();
  });

  it('shadows in a separate budget namespace without changing the provider payload', async () => {
    configure('shadow');
    const claim = vi.fn(async () => false);
    const target = bind(claim);
    const pending: Promise<unknown>[] = [];
    const result = await runWithWaitUntil(
      p => {
        pending.push(p);
      },
      () => admitPremiumAttempt('store', model, input)
    );
    await Promise.all(pending);
    expect(result).toEqual({ allowed: true, inputs: input });
    expect(target).toHaveBeenCalledWith(expect.stringMatching(/^premium-v1:shadow:/));
    expect(claim).toHaveBeenCalledTimes(1);
  });

  it('does not dispatch without a healthy grant, valid settings, a known model and bounded input', async () => {
    configure('enforce');
    const run = vi.fn(async () => ({ response: 'A provider reply' }));
    const guarded = guardAssistantAi(
      { run },
      undefined,
      undefined,
      'en',
      undefined,
      undefined,
      'store'
    );
    await guarded.run(model, input);
    expect(run).not.toHaveBeenCalled();
    const claim = vi.fn(async () => {
      throw new Error('offline');
    });
    bind(claim);
    await guarded.run(model, input);
    expect(run).not.toHaveBeenCalled();
    expect(await admitPremiumAttempt('store', 'unknown-model', input)).toEqual({ allowed: false });
    expect(await admitPremiumAttempt('store', model, { ...input, n: 2 })).toEqual({
      allowed: false,
    });
    expect(await admitPremiumAttempt('store', model, { ...input, max_tokens: Infinity })).toEqual({
      allowed: false,
    });
    vi.stubEnv('STORE_PREMIUM_AI_STORE_DAILY_MILLI_NEURONS', undefined);
    await guarded.run(model, input);
    expect(run).not.toHaveBeenCalled();
  });

  it('never charges a premium attempt rejected by the existing turn cap, including a retry', async () => {
    configure('enforce');
    const claim = vi.fn(async () => true);
    bind(claim);
    const run = vi.fn(async () => ({
      choices: [{ message: { content: '' }, finish_reason: 'length' }],
      usage: { prompt_tokens: 1, completion_tokens: 1200 },
    }));
    const exhausted = newTurnMeter(1200, 1200);
    const exhaustedGuard = guardAssistantAi(
      { run },
      undefined,
      undefined,
      'en',
      undefined,
      exhausted,
      'store'
    );
    await exhaustedGuard.run(model, input);
    expect(claim).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(exhausted.capKind).toBe('tokens');

    const oneCall = newTurnMeter(0, 5000, 1);
    const oneCallGuard = guardAssistantAi(
      { run },
      undefined,
      undefined,
      'en',
      undefined,
      oneCall,
      'store'
    );
    await oneCallGuard.run(model, input);
    expect(claim).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(oneCall.capKind).toBe('calls');
  });

  it('claims before dispatch and requires a second grant with a different ID for retry', async () => {
    configure('enforce');
    const order: string[] = [];
    const claim = vi.fn(async (c: PremiumClaim) => {
      order.push(c.attemptId);
      return order.length === 1;
    });
    bind(claim);
    const run = vi.fn(async () => {
      order.push('provider');
      return {
        choices: [{ message: { content: '' }, finish_reason: 'length' }],
        usage: { prompt_tokens: 1, completion_tokens: 1200 },
      };
    });
    const guarded = guardAssistantAi(
      { run },
      undefined,
      undefined,
      'en',
      undefined,
      undefined,
      'store'
    );
    await guarded.run(model, input);
    expect(claim).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(
      model,
      expect.objectContaining({ max_completion_tokens: 1200 })
    );
    expect(order[1]).toBe('provider');
    expect(order[0]).not.toBe(order[2]);
  });
});
