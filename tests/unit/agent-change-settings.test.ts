import { describe, it, expect } from 'vitest';
import {
  AGENT_APPROVAL_BOUNDS,
  AGENT_APPROVAL_DEFAULTS,
  resolveAgentApprovalSettings,
} from '@api/mcp/agent-change/settings';

describe('assistant approval limits', () => {
  it('absent or malformed settings give the safe defaults', () => {
    for (const raw of [
      undefined,
      null,
      'x',
      5,
      [],
      {},
      { priceDropPercent: 'lots' },
      { windowHours: NaN },
    ])
      expect(resolveAgentApprovalSettings(raw)).toEqual(AGENT_APPROVAL_DEFAULTS);
  });
  it('the defaults are the agreed starting values', () => {
    expect(AGENT_APPROVAL_DEFAULTS).toEqual({
      priceDropPercent: 20,
      couponPercent: 30,
      couponFixedMinor: 50_000,
      windowHours: 24,
      productsPerHour: 20,
    });
  });
  it('a stored value is clamped into its bounds, so no setting can switch the step off', () => {
    const wild = resolveAgentApprovalSettings({
      priceDropPercent: 100,
      couponPercent: 1000,
      couponFixedMinor: 99_999_999,
      windowHours: 100_000,
      productsPerHour: 9999,
    });
    for (const [k, [, hi]] of Object.entries(AGENT_APPROVAL_BOUNDS))
      expect(wild[k as keyof typeof wild]).toBe(hi);
    const tight = resolveAgentApprovalSettings({ priceDropPercent: 0, windowHours: -5 });
    expect(tight.priceDropPercent).toBe(1);
    expect(tight.windowHours).toBe(1);
  });
  it('a tighter limit is kept', () => {
    expect(resolveAgentApprovalSettings({ priceDropPercent: 5 }).priceDropPercent).toBe(5);
  });
});
