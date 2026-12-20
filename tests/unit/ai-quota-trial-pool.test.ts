/**
 * A trial store draws AI from the trial pool (fake-store hardening), not from the platform day every paying merchant
 * shares: it gets a tighter per-store ceiling, then a slot in the bounded pool. A paid store never touches either.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  status: 'trialing' as string,
  planCode: 'professional' as string,
  storeUsed: 0,
  slot: { allowed: true, used: 1 } as { allowed: boolean; used: number | null },
  poolTaken: 0,
}));

vi.mock('@api/lib/store-ai-switch', () => ({
  AI_DISABLED_BY_MERCHANT_CODE: 'AI_DISABLED_BY_MERCHANT',
  assertStoreAiEnabled: async () => undefined,
}));
vi.mock('../../apps/api/src/services/plan-entitlements', () => ({
  getEntitlements: async () => ({ status: h.status, planCode: h.planCode }),
}));
vi.mock('@ebda/database', () => ({
  hasTenantContext: () => false,
  withStore: async (_id: string, fn: (tx: unknown) => unknown) =>
    fn({ billingEvent: { findMany: async () => [] } }),
  prisma: { aiUsage: { count: async () => h.storeUsed } },
}));
vi.mock('../../apps/api/src/lib/definer', () => ({
  countAiUsage: async () => 0,
}));
vi.mock('../../apps/api/src/lib/ai-trial-pool', () => ({
  trialAiStoreDailyCap: () => 60,
  trialAiPoolDailyCap: () => 450,
  takeTrialPoolSlot: async () => {
    h.poolTaken += 1;
    return h.slot;
  },
}));

import { assertAiQuota, storeAiAllowance } from '../../apps/api/src/lib/ai-quota';

beforeEach(() => {
  vi.stubEnv('AI_STORE_DAILY_REQUEST_CAP', '150');
  vi.stubEnv('AI_DAILY_REQUEST_CAP', '1800');
  h.status = 'trialing';
  h.planCode = 'professional';
  h.storeUsed = 0;
  h.slot = { allowed: true, used: 1 };
  h.poolTaken = 0;
});

afterEach(() => vi.unstubAllEnvs());

describe('merchant-visible daily AI allowance', () => {
  it('shows 60 used, 60 limit and 0 remaining at the trial enforcement ceiling', async () => {
    h.storeUsed = 60;
    expect(await storeAiAllowance('s1')).toMatchObject({ used: 60, cap: 60, remaining: 0 });
    expect(h.poolTaken).toBe(0); // reading a meter does not spend a trial request
    await expect(assertAiQuota({ storeId: 's1' })).rejects.toThrow(/60\/60.*00:00 UTC/);
  });

  it('shows the paid base cap when the same store moves off trial', async () => {
    h.storeUsed = 60;
    h.status = 'active';
    expect(await storeAiAllowance('s1')).toMatchObject({ used: 60, cap: 150, remaining: 90 });
    await assertAiQuota({ storeId: 's1' });
    expect(h.poolTaken).toBe(0);
  });

  it('keeps a lower configured store ceiling on trial', async () => {
    vi.stubEnv('AI_STORE_DAILY_REQUEST_CAP', '40');
    h.storeUsed = 40;
    expect(await storeAiAllowance('s1')).toMatchObject({ used: 40, cap: 40, remaining: 0 });
    await expect(assertAiQuota({ storeId: 's1' })).rejects.toThrow(/40\/40/);
  });

  it('lets a non-entitled free store view usage without promising requests', async () => {
    h.status = 'canceled';
    h.planCode = 'free';
    expect(await storeAiAllowance('s1')).toMatchObject({ cap: 0, used: 0, remaining: 0 });
    await expect(assertAiQuota({ storeId: 's1' })).rejects.toMatchObject({
      code: 'AI_PLAN_REQUIRED',
    });
  });
});

describe('assertAiQuota on a trial store', () => {
  it('takes a slot in the trial pool on every allowed call', async () => {
    await assertAiQuota({ storeId: 's1' });
    expect(h.poolTaken).toBe(1);
  });

  it('refuses past the trial per-store ceiling before touching the pool', async () => {
    h.storeUsed = 60;
    const err = await assertAiQuota({ storeId: 's1' }).catch(e => e);
    expect(err).toMatchObject({ statusCode: 429, code: 'AI_QUOTA_STORE_DAILY_EXCEEDED' });
    expect(err.message).toMatch(/trial/i);
    expect(h.poolTaken).toBe(0);
  });

  it('refuses when the shared trial pool is spent, even inside the per-store ceiling', async () => {
    h.storeUsed = 5;
    h.slot = { allowed: false, used: 451 };
    const err = await assertAiQuota({ storeId: 's1' }).catch(e => e);
    expect(err).toMatchObject({ statusCode: 429, code: 'AI_QUOTA_DAILY_EXCEEDED' });
    expect(err.message).toMatch(/trial/i);
  });

  it('leaves a PAID store on the platform day: no trial pool is consulted', async () => {
    h.status = 'active';
    await assertAiQuota({ storeId: 's1' });
    expect(h.poolTaken).toBe(0);
  });
});
