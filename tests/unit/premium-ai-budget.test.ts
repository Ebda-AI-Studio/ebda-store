import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearCfBindings, runWithWaitUntil, setCfBindings } from '../../apps/api/src/cf/bindings';
import {
  admitPremiumAttempt,
  premiumBillableMilliNeurons,
  type PremiumClaim,
  type PremiumSettle,
} from '../../apps/api/src/lib/ai/premium-budget';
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
    expect(result).toMatchObject({ allowed: true, inputs: input });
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

describe('settling a premium reservation down to real usage', () => {
  const usageReply = (p: number, o: number) => ({
    usage: { prompt_tokens: p, completion_tokens: o },
  });
  // glm-5.3: 127273 in / 400000 out neurons per M tokens. Settle charges real INPUT + the reserved output CAP (1200), rounded up.
  const CAP = 1200;
  const milli = (p: number) => Math.ceil((p * 127273 + CAP * 400000) / 1000);

  const wire = (claimOk = true) => {
    const settles: PremiumSettle[] = [];
    const names: string[] = [];
    setCfBindings({
      PREMIUM_AI_BUDGET: {
        idFromName: (x: string) => {
          names.push(x);
          return x;
        },
        get: () => ({
          claim: (async () => claimOk) as never,
          settle: (async (s: PremiumSettle) => {
            settles.push(s);
            return { status: 'refunded', refund: 1, reserved: 2 };
          }) as never,
        }),
      },
    });
    return { settles, names };
  };
  const admit = async (mode: 'shadow' | 'enforce') => {
    configure(mode);
    const pending: Promise<unknown>[] = [];
    const result = await runWithWaitUntil(
      p => {
        pending.push(p);
      },
      () => admitPremiumAttempt('store', model, input)
    );
    /** Settle with a reply, then wait for every detached write. */
    const settleWith = async (reply: unknown) => {
      await runWithWaitUntil(
        p => {
          pending.push(p);
        },
        async () => {
          if (result.allowed) result.settle?.(reply);
        }
      );
      await Promise.all(pending);
    };
    return { result, settleWith };
  };

  it('converts trusted usage to integer milli-neurons and refuses every doubtful shape', () => {
    expect(premiumBillableMilliNeurons(model, usageReply(1000, 200), CAP)).toBe(milli(1000));
    expect(Number.isInteger(premiumBillableMilliNeurons(model, usageReply(7, 3), CAP))).toBe(true);
    expect(premiumBillableMilliNeurons(model, { result: usageReply(5, 5) }, CAP)).toBe(milli(5));
    for (const bad of [
      undefined,
      null,
      {},
      { response: 'x' },
      usageReply(0, 0),
      usageReply(0, 50),
      usageReply(50, 0),
      usageReply(1.5, 10),
      usageReply(-1, 10),
      usageReply(Number.NaN, 10),
      { usage: { prompt_tokens: 10 } },
      { ...usageReply(10, 10), error: 'boom' },
      { ...usageReply(10, 10), errors: [{ code: 1 }] },
    ])
      expect(premiumBillableMilliNeurons(model, bad, CAP)).toBeNull();
    expect(
      premiumBillableMilliNeurons('@cf/openai/gpt-oss-120b', usageReply(5, 5), CAP)
    ).toBeNull();
  });

  it('never refunds on the output side: completion below the cap, or reasoning tokens, change nothing', () => {
    const atCap = premiumBillableMilliNeurons(model, usageReply(5000, 1200), CAP);
    // a tiny reported completion, and a reply that carries uncounted reasoning tokens: same charge as a full-cap completion
    expect(premiumBillableMilliNeurons(model, usageReply(5000, 40), CAP)).toBe(atCap);
    expect(
      premiumBillableMilliNeurons(
        model,
        {
          usage: {
            prompt_tokens: 5000,
            completion_tokens: 40,
            completion_tokens_details: { reasoning_tokens: 1150 },
          },
        },
        CAP
      )
    ).toBe(atCap);
    expect(atCap).toBe(milli(5000));
    // the only refund is unused input: real input is far below the 1,048,576-token reserve
    expect(milli(5000)).toBeLessThan(Math.ceil((1_048_576 * 127273 + CAP * 400000) / 1000));
    // a bad cap is ambiguous: nothing is given back
    expect(premiumBillableMilliNeurons(model, usageReply(5000, 40), 0)).toBeNull();
  });

  it.each(['shadow', 'enforce'] as const)(
    'settles once in the %s lane after a successful call',
    async lane => {
      const { settles, names } = wire();
      const { result, settleWith } = await admit(lane);
      expect(result.allowed).toBe(true);
      await settleWith(usageReply(1000, 200));
      expect(settles).toHaveLength(1);
      expect(settles[0].actual).toBe(milli(1000));
      expect(names.every(n => n.startsWith(`premium-v1:${lane}:`))).toBe(true);
    }
  );

  it('never settles for missing usage, a denied shadow claim, or a failed call', async () => {
    const { settles } = wire();
    const a = await admit('enforce');
    await a.settleWith({ response: 'no usage' });
    expect(settles).toHaveLength(0);

    const denied = wire(false);
    const b = await admit('shadow');
    await b.settleWith(usageReply(10, 10));
    expect(denied.settles).toHaveLength(0);
  });

  it('the assistant guard settles after a good reply and never after a failed provider call', async () => {
    const { settles } = wire();
    configure('enforce');
    const pending: Promise<unknown>[] = [];
    const collect = (p: Promise<unknown>) => {
      pending.push(p);
    };
    const reply = {
      choices: [{ message: { content: 'Your order is on its way.' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 900, completion_tokens: 40 },
    };
    const good = guardAssistantAi(
      { run: vi.fn(async () => reply) },
      undefined,
      undefined,
      'en',
      undefined,
      undefined,
      'store'
    );
    await runWithWaitUntil(collect, () => good.run(model, input));
    await Promise.all(pending);
    expect(settles).toHaveLength(1);
    expect(settles[0].actual).toBe(milli(900));

    const bad = guardAssistantAi(
      {
        run: vi.fn(async () => {
          throw new Error('stream cut');
        }),
      },
      undefined,
      undefined,
      'en',
      undefined,
      undefined,
      'store'
    );
    await runWithWaitUntil(collect, () => bad.run(model, input).catch(() => undefined));
    await Promise.all(pending);
    expect(settles).toHaveLength(1); // the failed attempt's reservation stays whole
  });
});
