import { describe, expect, it, vi } from 'vitest';

// Row 3273 (TRIAL-END-ONE-STORY-1): the "what happens on day 15" lines on the marketing site take the trial and pause lengths from
// packages/shared/src/trial-end.ts, the same numbers the trial email and the billing page print. Mocked to 21 and 5, the lines say 21, 22 and 5.
vi.mock('@ebda/shared', async importOriginal => ({
  ...(await importOriginal<object>()),
  TRIAL_LENGTH_DAYS: 21,
  UNPAID_PAUSE_DAYS: 5,
}));

describe('DAY_15 has one source for its numbers', () => {
  it('follows trial-end.ts, not a copy of 14 and 3', async () => {
    const { DAY_15 } = await import('../../apps/marketing/src/lib/setup-help');
    const en = DAY_15.en.lines.join(' ');
    expect(en).toContain('first 21 days');
    expect(en).toContain('On day 22');
    expect(en).toContain('within 5 days');
    expect(DAY_15.ar.lines.join(' ')).toContain('21');
    expect(DAY_15.en.q).toContain('21 days');
  });
});
