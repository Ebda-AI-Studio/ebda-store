/**
 * A trial store draws AI from the trial pool (fake-store hardening), not from the platform day every paying merchant
 * shares: it gets a tighter per-store ceiling, then a slot in the bounded pool. A paid store never touches either.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  status: 'trialing' as string,
  planCode: 'professional' as string,
  storeUsed: 0,
  slot: { allowed: true, used: 1 } as { allowed: boolean; used: number | null },
  poolTaken: 0,
  poolPreviews: 0,
  platformUsed: 0,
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
  countAiUsage: async () => h.platformUsed,
}));
vi.mock('../../apps/api/src/lib/ai-trial-pool', () => ({
  trialAiStoreDailyCap: () => 60,
  trialAiPoolDailyCap: () => 450,
  previewTrialPoolSlot: async () => {
    h.poolPreviews += 1;
    return h.slot;
  },
  takeTrialPoolSlot: async () => {
    h.poolTaken += 1;
    return h.slot;
  },
}));

import { assertAiQuota } from '../../apps/api/src/lib/ai-quota';

beforeEach(() => {
  h.status = 'trialing';
  h.planCode = 'professional';
  h.storeUsed = 0;
  h.slot = { allowed: true, used: 1 };
  h.poolTaken = 0;
  h.poolPreviews = 0;
  h.platformUsed = 0;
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

  it('previews trial capacity without debiting it, even when full', async () => {
    await assertAiQuota({ storeId: 's1', bulk: true, reserve: false });
    h.slot = { allowed: false, used: 450 };
    await expect(
      assertAiQuota({ storeId: 's1', bulk: true, reserve: false })
    ).rejects.toMatchObject({
      code: 'AI_QUOTA_DAILY_EXCEEDED',
    });
    expect(h.poolPreviews).toBe(2);
    expect(h.poolTaken).toBe(0);
  });

  it('does not debit the pool when the platform cap refuses a real attempt', async () => {
    h.platformUsed = Number.MAX_SAFE_INTEGER;
    await expect(assertAiQuota({ storeId: 's1' })).rejects.toMatchObject({
      code: 'AI_QUOTA_DAILY_EXCEEDED',
    });
    expect(h.poolTaken).toBe(0);
    expect(h.poolPreviews).toBe(0);
  });

  it('still claims a trial slot for a provider retry within a held store slot', async () => {
    await assertAiQuota({ storeId: 's1', retry: true });
    expect(h.poolTaken).toBe(1);
    expect(h.poolPreviews).toBe(0);
  });

  it('leaves a PAID store on the platform day: no trial pool is consulted', async () => {
    h.status = 'active';
    await assertAiQuota({ storeId: 's1' });
    expect(h.poolTaken).toBe(0);
  });
});
