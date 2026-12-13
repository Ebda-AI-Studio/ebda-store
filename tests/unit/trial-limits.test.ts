/**
 * The signup trial's own ceilings (fake-store hardening): the Growth plan's unlimited storage becomes a real number
 * while the subscription is `trialing`, and nothing here can ever raise a plan's own limit.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';

const ent = vi.hoisted(() => ({
  status: 'trialing',
  planStorageMb: null as number | null,
}));

vi.mock('@ebda/database', () => ({
  withStore: async (_id: string, fn: (tx: unknown) => unknown) =>
    fn({
      storeSubscription: {
        findUnique: async () => ({
          status: ent.status,
          planCode: 'professional',
          currentPeriodEnd: null,
          trialEndsAt: null,
          pastDueSince: null,
          cancelAtPeriodEnd: false,
          ordersOverLimitMonth: null,
          billingMethod: 'instapay',
          provider: null,
          providerPaymentMethodRef: null,
          nextRetryAt: null,
        }),
      },
      plan: {
        findUnique: async () => {
          // Loaded at call time: a vi.mock factory is hoisted above the imports, so the seed cannot be read there.
          const { DEFAULT_PLAN_SEEDS } = await import('@ebda/shared');
          const growth = DEFAULT_PLAN_SEEDS.find(p => p.code === 'professional')!;
          return {
            code: growth.code,
            nameEn: growth.nameEn,
            nameAr: growth.nameAr,
            featureTier: growth.featureTier,
            limits: { ...growth.limits, maxStorageMb: ent.planStorageMb },
          };
        },
      },
    }),
}));
vi.mock('../../apps/api/src/lib/platform-db', () => ({ platformDb: async () => null }));
vi.mock('../../apps/api/src/lib/store-plan', () => ({
  readStorePlan: async () => ({ plan: 'professional' }),
}));

import { withTrialLimits } from '../../apps/api/src/lib/trial-limits';
import { getEntitlements } from '../../apps/api/src/services/plan-entitlements';

const originalEnv = { ...process.env };
afterEach(() => {
  process.env = { ...originalEnv };
  ent.status = 'trialing';
  ent.planStorageMb = null;
});

describe('withTrialLimits', () => {
  it('turns the Growth plan’s unlimited storage into the trial ceiling', () => {
    expect(withTrialLimits({ maxStorageMb: null }, 'trialing').maxStorageMb).toBe(2048);
  });

  it('never raises a plan that is already below the ceiling', () => {
    expect(withTrialLimits({ maxStorageMb: 500 }, 'trialing').maxStorageMb).toBe(500);
  });

  it('lowers a plan that is above the ceiling', () => {
    expect(withTrialLimits({ maxStorageMb: 20_000 }, 'trialing').maxStorageMb).toBe(2048);
  });

  it.each(['active', 'past_due', 'comped', 'canceled', 'none'])('leaves %s untouched', status => {
    expect(withTrialLimits({ maxStorageMb: null }, status).maxStorageMb).toBeNull();
  });

  it('reads TRIAL_MAX_STORAGE_MB on every call', () => {
    process.env.TRIAL_MAX_STORAGE_MB = '300';
    expect(withTrialLimits({ maxStorageMb: null }, 'trialing').maxStorageMb).toBe(300);
    process.env.TRIAL_MAX_STORAGE_MB = '';
    expect(withTrialLimits({ maxStorageMb: null }, 'trialing').maxStorageMb).toBe(2048);
  });
});

describe('getEntitlements on a trial store', () => {
  it('reports the trial ceiling instead of Growth’s unlimited storage', async () => {
    const e = await getEntitlements('store-1');
    expect(e?.status).toBe('trialing');
    expect(e?.limits.maxStorageMb).toBe(2048);
  });

  it('gives the plan’s own limit back once the trial is paid', async () => {
    ent.status = 'active';
    ent.planStorageMb = null;
    const e = await getEntitlements('store-1');
    expect(e?.limits.maxStorageMb).toBeNull();
  });

  it('does not raise a paid plan that is already under the ceiling', async () => {
    ent.status = 'active';
    ent.planStorageMb = 500;
    const e = await getEntitlements('store-1');
    expect(e?.limits.maxStorageMb).toBe(500);
  });
});
