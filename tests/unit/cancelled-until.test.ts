import { describe, it, expect } from 'vitest';
import { cancelledUntil, dayAr } from '../../apps/api/src/services/billing/cancelled-until';

const now = new Date('2026-06-01T00:00:00Z');
const sub = (status: string, trialEndsAt: string | null, currentPeriodEnd: string) => ({
  cancelAtPeriodEnd: true,
  status,
  trialEndsAt: trialEndsAt ? new Date(trialEndsAt) : null,
  currentPeriodEnd: new Date(currentPeriodEnd),
});

describe('cancelledUntil names the day billing really ends', () => {
  it('a trial ends on its trial date, as billing does', () => {
    const s = sub('trialing', '2026-06-10T10:00:00Z', '2026-07-01T10:00:00Z');
    expect(cancelledUntil(s, now)?.toISOString()).toBe('2026-06-10T10:00:00.000Z');
  });
  it('a paid subscription ends on its period end', () => {
    const s = sub('active', '2026-06-10T10:00:00Z', '2026-07-01T10:00:00Z');
    expect(cancelledUntil(s, now)?.toISOString()).toBe('2026-07-01T10:00:00.000Z');
  });
  it('says the Cairo day, not the UTC one', () => {
    expect(dayAr(new Date('2026-12-31T22:30:00Z'))).toContain('2027');
  });
});
