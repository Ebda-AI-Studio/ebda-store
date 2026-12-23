/**
 * PLAN-AI-1 / register row 3682 (COST-BOUNDED-1216, COST 3): a monthly AI allowance per plan, warnings at 80% and 100%,
 * and a limit checked BEFORE the model call. The allowance numbers are Ahmad's decision, so every test passes its own table.
 * Fails first: `lib/ai/plan-allowance` does not exist yet (docs/plans/2026-12-21-plan-ai-1.md).
 */
import { describe, it, expect } from 'vitest';
import {
  allowanceState,
  monthlyNeuronAllowance,
  wouldExceed,
} from '../../apps/api/src/lib/ai/plan-allowance';

const TABLE = { starter: 1_000, growth: 5_000, business: 20_000 } as const;
const milli = (neurons: number) => neurons * 1000;

describe('monthlyNeuronAllowance', () => {
  it('reads the plan from the table', () => {
    expect(monthlyNeuronAllowance('growth', TABLE)).toBe(5_000);
  });
  it('an unknown plan gets the SMALLEST paid allowance, never unlimited', () => {
    expect(monthlyNeuronAllowance('mystery', TABLE)).toBe(1_000);
  });
});

describe('allowanceState', () => {
  it('ok below 80%, warn from 80%, blocked from 100%', () => {
    expect(allowanceState({ usedMilli: milli(799), allowanceNeurons: 1000 }).state).toBe('ok');
    expect(allowanceState({ usedMilli: milli(800), allowanceNeurons: 1000 }).state).toBe('warn');
    expect(allowanceState({ usedMilli: milli(999), allowanceNeurons: 1000 }).state).toBe('warn');
    expect(allowanceState({ usedMilli: milli(1000), allowanceNeurons: 1000 }).state).toBe(
      'blocked'
    );
    expect(allowanceState({ usedMilli: milli(5000), allowanceNeurons: 1000 }).state).toBe(
      'blocked'
    );
  });
  it('reports the percentage, capped for display at what was used', () => {
    expect(allowanceState({ usedMilli: milli(250), allowanceNeurons: 1000 }).pct).toBe(25);
  });
  it('a zero allowance is blocked: zero is never green', () => {
    expect(allowanceState({ usedMilli: 0, allowanceNeurons: 0 }).state).toBe('blocked');
  });
});

describe('wouldExceed (the limit before the call)', () => {
  it('refuses a call whose estimate crosses the allowance, allows one that lands exactly on it', () => {
    expect(
      wouldExceed({ usedMilli: milli(900), allowanceNeurons: 1000, estimateMilli: milli(101) })
    ).toBe(true);
    expect(
      wouldExceed({ usedMilli: milli(900), allowanceNeurons: 1000, estimateMilli: milli(100) })
    ).toBe(false);
  });
  it('an unknown estimate (null) is judged on what is already used', () => {
    expect(
      wouldExceed({ usedMilli: milli(1000), allowanceNeurons: 1000, estimateMilli: null })
    ).toBe(true);
    expect(wouldExceed({ usedMilli: milli(10), allowanceNeurons: 1000, estimateMilli: null })).toBe(
      false
    );
  });
});
