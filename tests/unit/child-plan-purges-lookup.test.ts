/**
 * Ruling RESOLVE-SWR-2: a child shop's plan follows its parent's. The storefront remembers the lookup that lists the
 * plan's features, so both directions (parent lapsed, parent paid) clear it, after the write, and only when the plan changed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const PARENT = '11111111-1111-4111-8111-111111111111';
const CHILD = '22222222-2222-4222-8222-222222222222';
const h = vi.hoisted(() => ({
  steps: [] as string[],
  parent: { planCode: 'business', status: 'active' },
  changed: 1,
}));
vi.mock('../../apps/api/src/services/store.service', async importOriginal => ({
  ...(await importOriginal<object>()),
  bustStoreCachesById: async (id: string) => void h.steps.push(`clear ${id}`),
}));
vi.mock('../../apps/api/src/services/feature.service', async importOriginal => ({
  ...(await importOriginal<object>()),
  featureService: { invalidateCache: async (id: string) => void h.steps.push(`features ${id}`) },
}));
vi.mock('../../apps/api/src/services/billing/billing-parent', async importOriginal => ({
  ...(await importOriginal<object>()),
  childCoverage: () => ({ covered: true }),
}));
vi.mock('../../apps/api/src/services/plan-entitlements', async importOriginal => ({
  ...(await importOriginal<object>()),
  getEntitlements: async () => ({ limits: { stores: 3 }, planCode: 'business' }),
}));
vi.mock('../../apps/api/src/lib/repo-factory', async importOriginal => ({
  ...(await importOriginal<object>()),
  storeUpdate: async (_tx: unknown, a: { where: { id: string }; data: { plan: string } }) =>
    void h.steps.push(`plan ${a.where.id} ${a.data.plan}`),
}));
vi.mock('@ebda/database', async importOriginal => {
  const row = (id: string, day: number) => ({
    id,
    ownerId: 'owner',
    status: 'active',
    isDemo: false,
    deletedAt: null,
    createdAt: new Date(2026, 0, day),
  });
  const tx = {
    store: {
      findMany: async () => [row(PARENT, 1), row(CHILD, 2)],
      findUnique: async () => row(CHILD, 2),
    },
    storeSubscription: {
      findUnique: async () => h.parent,
      updateMany: async () => ({ count: h.changed }),
    },
    plan: { findUnique: async () => ({ featureTier: 'enterprise' }) },
  };
  const run = (_id: string, fn: (t: unknown) => unknown) => fn(tx);
  return { ...(await importOriginal<object>()), prisma: tx, withStore: run, withUser: run };
});

import { syncChildSubscriptions } from '../../apps/api/src/services/billing/account.service';

beforeEach(() => {
  h.steps.length = 0;
  h.parent = { planCode: 'business', status: 'active' };
  h.changed = 1;
});

describe('syncChildSubscriptions', () => {
  it('a plan that came from the parent clears the child shop', async () => {
    await syncChildSubscriptions('owner');
    expect(h.steps).toEqual([`plan ${CHILD} enterprise`, `features ${CHILD}`, `clear ${CHILD}`]);
  });

  it('a plan that ended with the parent clears the child shop', async () => {
    h.parent = { planCode: 'free', status: 'canceled' };
    await syncChildSubscriptions('owner');
    expect(h.steps).toEqual([`plan ${CHILD} free`, `features ${CHILD}`, `clear ${CHILD}`]);
  });

  it('nothing changed: nothing is cleared', async () => {
    h.changed = 0;
    await syncChildSubscriptions('owner');
    expect(h.steps).toEqual([]);
  });
});
