/** QA 2026-12-14 (Yupa billing, super admin): the plan list showed "Founding (free) (founding_free) · hidden" (raw plan code). */
import { describe, it, expect } from 'vitest';
import { planOptionName } from '../../apps/admin/src/lib/plan-option-label';

const name = (p: { code: string; nameEn: string }) => p.nameEn;
describe('plan option name', () => {
  const plans = [
    { code: 'founding_free', nameEn: 'Founding (free)' },
    { code: 'growth', nameEn: 'Growth' },
    { code: 'growth_legacy', nameEn: 'Growth' },
  ];
  it('shows the name only, never the raw code', () => {
    expect(planOptionName(plans[0]!, plans, name)).toBe('Founding (free)');
  });
  it('adds the code only to tell apart two plans with the same name', () => {
    expect(planOptionName(plans[1]!, plans, name)).toBe('Growth (growth)');
    expect(planOptionName(plans[2]!, plans, name)).toBe('Growth (growth_legacy)');
  });
});
