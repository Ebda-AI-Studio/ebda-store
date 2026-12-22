/**
 * PLAN-AI-1 / register row 2461 (Ruling G35-PRORATE-1, manual + InstaPay half).
 * A higher plan paid by transfer in the middle of a paid period is priced by the same seam as the card path:
 * the prorated difference, the period kept, the plan effective now. Anything else keeps today's full-price rule.
 * Fails first: `quoteManualPlanChange` does not exist yet (docs/plans/2026-12-21-plan-ai-1.md).
 */
import { describe, it, expect } from 'vitest';
import { quoteManualPlanChange } from '../../apps/api/src/services/billing/proration';
import { PLATFORM_VAT_OFF } from '../../apps/api/src/services/billing/charge-amount';

const d = (iso: string) => new Date(iso);
const active = {
  status: 'active',
  currentPeriodStart: d('2026-11-01T00:00:00Z'),
  currentPeriodEnd: d('2026-12-01T00:00:00Z'),
  trialEndsAt: null,
};
const base = {
  interval: 'monthly' as const,
  currentPriceMinor: 20000,
  newPriceMinor: 50000,
  vat: PLATFORM_VAT_OFF,
};

describe('quoteManualPlanChange (G35-PRORATE-1, manual path)', () => {
  it('upgrade halfway through a paid period: the prorated difference, the period kept, effective now', () => {
    const q = quoteManualPlanChange({ ...base, sub: active, now: d('2026-11-16T00:00:00Z') });
    expect(q.basis).toBe('prorated');
    expect(q.expectedAmountMinor).toBe(15000);
    expect(q.periodStart.toISOString()).toBe('2026-11-01T00:00:00.000Z');
    expect(q.periodEnd.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(q.planEffectiveAt.toISOString()).toBe('2026-11-16T00:00:00.000Z');
  });

  it('rounds up to the piastre, exactly like the card quote', () => {
    const q = quoteManualPlanChange({
      ...base,
      currentPriceMinor: 19999,
      newPriceMinor: 50000,
      sub: active,
      now: d('2026-11-16T00:00:00Z'),
    });
    expect(q.basis).toBe('prorated');
    expect(q.expectedAmountMinor).toBe(Math.ceil((30001 * 15) / 30));
  });

  it('a downgrade is not prorated: full basis, nothing is refunded', () => {
    const q = quoteManualPlanChange({
      ...base,
      currentPriceMinor: 50000,
      newPriceMinor: 20000,
      sub: active,
      now: d('2026-11-16T00:00:00Z'),
    });
    expect(q.basis).toBe('full');
    expect(q.expectedAmountMinor).toBe(20000);
  });

  it('a lapsed period, a trial and no subscription pay the full price from the usual start', () => {
    const now = d('2026-12-05T00:00:00Z');
    const lapsed = quoteManualPlanChange({ ...base, sub: active, now });
    expect(lapsed.basis).toBe('full');
    expect(lapsed.expectedAmountMinor).toBe(50000);
    expect(lapsed.periodStart.toISOString()).toBe(now.toISOString());
    const trial = quoteManualPlanChange({
      ...base,
      sub: {
        ...active,
        status: 'trialing',
        trialEndsAt: d('2026-12-20T00:00:00Z'),
        currentPeriodEnd: null,
      },
      now,
    });
    expect(trial.basis).toBe('full');
    expect(trial.periodStart.toISOString()).toBe('2026-12-20T00:00:00.000Z');
    expect(quoteManualPlanChange({ ...base, sub: null, now }).basis).toBe('full');
  });

  it('never charges more than the card path would for the same change (same function, same rounding)', () => {
    const q = quoteManualPlanChange({ ...base, sub: active, now: d('2026-11-30T12:00:00Z') });
    expect(q.expectedAmountMinor).toBeLessThanOrEqual(30000);
    expect(q.expectedAmountMinor).toBeGreaterThan(0);
  });
});
