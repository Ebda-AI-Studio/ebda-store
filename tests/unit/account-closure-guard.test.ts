import { describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({ owned: vi.fn(), sub: vi.fn() }));
vi.mock('@api/lib/definer', () => ({ ownedStoreIds: (...a: unknown[]) => h.owned(...a) }));
vi.mock('@ebda/database', () => ({
  withStore: (id: string, fn: (tx: unknown) => unknown) =>
    fn({ storeSubscription: { findUnique: () => h.sub(id) } }),
}));

import { liveBilledStoresOf } from '@api/services/account-closure-guard';

describe('liveBilledStoresOf', () => {
  it('counts active, past_due and trialing; ignores comped, canceled, the free plan and no subscription', async () => {
    h.owned.mockResolvedValue(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    const by: Record<string, unknown> = {
      a: { status: 'active', planCode: 'growth' },
      b: { status: 'past_due', planCode: 'growth' },
      c: { status: 'trialing', planCode: 'growth' },
      d: { status: 'comped', planCode: 'comped' },
      e: { status: 'canceled', planCode: 'growth' },
      f: null,
      // a super admin assigned the free plan: `active`, and cancelling it answers NOTHING_TO_CANCEL
      g: { status: 'active', planCode: 'free' },
    };
    h.sub.mockImplementation(async (id: string) => by[id]);
    expect(await liveBilledStoresOf('u')).toEqual(['a', 'b', 'c']);
  });
});
