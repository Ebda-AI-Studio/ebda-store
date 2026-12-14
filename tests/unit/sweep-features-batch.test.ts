/**
 * Sentry N+1 class (store_features / store_subscriptions per store): resolving the feature map of N stores inside a sweep
 * scope costs a CONSTANT number of platform reads (1 + constant, not N), and every later per-store call is a memo hit.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@api/services/redis.service', () => ({
  redis: { get: vi.fn().mockResolvedValue(null), set: vi.fn(), delete: vi.fn() },
}));

const calls = vi.hoisted(() => ({
  n: { feature: 0, sub: 0, plan: 0, addon: 0, perStore: 0 },
  /** running add-on terms (platform billing_events) by store: `{ planCode, forPeriodEnd }` rows */
  addons: new Map<string, Array<{ storeId: string; planCode: string; forPeriodEnd: Date }>>(),
  gone: new Set<string>(),
  pgRemoved: true,
  liveAbandoned: true,
  /** override rows the platform D1 returns (SF-EXPIRY-1 rows carry expiresAt) */
  overrides: [] as Array<{
    storeId: string;
    featureKey: string;
    enabled: boolean;
    expiresAt: Date | null;
  }>,
}));
vi.mock('@api/lib/postgres-present', () => ({
  postgresRemovedOnThisWorker: () => calls.pgRemoved,
}));

vi.mock('@ebda/database', () => ({
  prisma: {},
  Prisma: {},
  withMoneyTx: vi.fn(),
  withStore: vi.fn(async (_id: string, fn: (tx: unknown) => unknown) => {
    calls.n.perStore++;
    return fn({
      store: { findUnique: async () => ({ plan: 'free' }) },
      storeFeature: {
        findMany: async () => [{ featureKey: 'abandoned_cart', enabled: calls.liveAbandoned }],
      },
      storeSubscription: { findUnique: async () => null },
      plan: { findUnique: async () => null },
      billingEvent: { findMany: async () => [] }, // running add-ons (none on the live path here)
    });
  }),
}));
vi.mock('@api/lib/platform-db', () => ({
  platformDb: async () => ({
    // D1 `stores.plan` is the authoritative plan of a DO store (NZ-D20): readStorePlan reads it here
    store: { findUnique: async () => ({ plan: 'free' }) },
    storeFeature: {
      // honours `select`, like the real client: a column the query does not ask for does not come back
      findMany: async (a?: { select?: Record<string, boolean> }) => {
        calls.n.feature++;
        const select = a?.select;
        return calls.overrides.map(r =>
          select ? Object.fromEntries(Object.entries(r).filter(([k]) => select[k])) : r
        );
      },
    },
    storeSubscription: {
      findUnique: async () => null,
      findMany: async () => {
        calls.n.sub++;
        return [];
      },
    },
    plan: {
      findMany: async () => {
        calls.n.plan++;
        return [];
      },
    },
    // running add-on terms of the whole chunk, one statement (billing_events, planCode addon:*)
    billingEvent: {
      findMany: async (a: { where: { storeId: { in: string[] }; forPeriodEnd: { gt: Date } } }) => {
        calls.n.addon++;
        // the query's own filter: only terms still ahead (ended terms never come back from the database)
        return a.where.storeId.in
          .flatMap(id => calls.addons.get(id) ?? [])
          .filter(r => r.forPeriodEnd > a.where.forPeriodEnd.gt);
      },
    },
  }),
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeRepo: async (id: string) => {
    if (calls.gone.has(id)) throw new Error('STORE_NOT_FOUND');
    return {
      backend: 'do',
      db: { store: { findUnique: async () => ({ plan: 'free' }) } },
    };
  },
  storeUpdate: vi.fn(),
  // readStorePlan reads a DO store's plan once per request through this memo (NZ-D20); no request scope here, so just run it
  requestPlanMemo: (_id: string, fn: () => Promise<unknown>) => fn(),
}));

import { featureService } from '@api/services/feature.service';
import { withSweepScope } from '@api/lib/sweep-scope';

describe('feature maps for N stores in a sweep scope', () => {
  beforeEach(() => {
    calls.n = { feature: 0, sub: 0, plan: 0, addon: 0, perStore: 0 };
    calls.addons.clear();
    calls.gone.clear();
    calls.pgRemoved = true;
    calls.liveAbandoned = true;
    calls.overrides = [];
  });

  for (const n of [10, 120]) {
    it(`${n} stores: platform reads do not grow with N`, async () => {
      const ids = Array.from({ length: n }, (_, i) => `s${i}`);
      await withSweepScope(async () => {
        await featureService.prefetchStoreFeatures(ids);
        await featureService.selectEnabled(ids, 'abandoned_cart');
      });
      const chunks = Math.ceil(n / 50);
      expect(calls.n.feature).toBe(chunks);
      expect(calls.n.sub).toBe(chunks);
      expect(calls.n.plan).toBe(chunks);
      expect(calls.n.addon).toBe(chunks); // running add-ons: one read per chunk, not one per store
      expect(calls.n.perStore).toBe(0);
    });
  }

  it('1 gone store of 50: only that store resolves per store, the other 49 stay batched', async () => {
    const ids = Array.from({ length: 50 }, (_, i) => `g${i}`);
    calls.gone.add('g7');
    await withSweepScope(async () => {
      await featureService.prefetchStoreFeatures(ids);
    });
    expect(calls.n.feature).toBe(1);
    expect(calls.n.perStore).toBe(0); // prefetch never falls back by itself; the gone store is simply left out
    let selected: string[] = [];
    await withSweepScope(async () => {
      selected = await featureService.selectEnabled(ids, 'abandoned_cart');
    });
    expect(selected).not.toContain('g7'); // live check of the gone store failed -> not selected, sweep goes on
    expect(selected.length).toBe(0); // free plan baseline has no abandoned_cart override rows here
    expect(calls.n.perStore).toBe(1); // exactly the gone store, once
  });

  it('prefetch is skipped when Postgres is bound (getEntitlements reads it first): per-store path', async () => {
    calls.pgRemoved = false;
    await withSweepScope(async () => {
      await featureService.prefetchStoreFeatures(['p1', 'p2']);
    });
    expect(calls.n.feature + calls.n.sub + calls.n.plan).toBe(0);
  });

  it('a downgrade mid-run: selection used the prefetch, the live check before the paid action sees it', async () => {
    calls.liveAbandoned = true;
    calls.overrides = [];
    await withSweepScope(async () => {
      // prefetch seeds (D1 override rows are empty, so selection comes from the plan baseline)
      await featureService.prefetchStoreFeatures(['d1']);
      // the live entitlement (override row) is revoked mid-run
      calls.liveAbandoned = false;
      const live = await featureService.isFeatureEnabled('d1', 'abandoned_cart');
      expect(live).toBe(false); // the paid side effect is skipped on this answer
      // and invalidateCache drops the prefetched map for the rest of the run
      await featureService.invalidateCache('d1');
    });
  });

  it('a running add-on term enables its feature in the batched map (an add-on is an entitlement on the sweep path too)', async () => {
    const day = 86_400_000;
    calls.addons.set('a1', [
      {
        storeId: 'a1',
        planCode: 'addon:feature:loyalty',
        forPeriodEnd: new Date(Date.now() + 10 * day),
      },
    ]);
    let selected: string[] = [];
    await withSweepScope(async () => {
      await featureService.prefetchStoreFeatures(['a1', 'a2']);
      selected = await featureService.selectEnabled(['a1', 'a2'], 'loyalty');
    });
    expect(selected).toEqual(['a1']); // the store with the paid term; the other free store has none
    expect(calls.n.addon).toBe(1);
    expect(calls.n.perStore).toBe(0); // answered from the batch, no per-store fallback
  });

  it('SF-EXPIRY-1: an override past its expiry stops deciding on the batched path too; one in the future still does', async () => {
    const day = 86_400_000;
    calls.overrides = [
      {
        storeId: 'a1',
        featureKey: 'loyalty',
        enabled: true,
        expiresAt: new Date(Date.now() - day),
      },
      {
        storeId: 'a2',
        featureKey: 'loyalty',
        enabled: true,
        expiresAt: new Date(Date.now() + day),
      },
      { storeId: 'a3', featureKey: 'loyalty', enabled: true, expiresAt: null },
    ];
    let selected: string[] = [];
    await withSweepScope(async () => {
      await featureService.prefetchStoreFeatures(['a1', 'a2', 'a3']);
      selected = await featureService.selectEnabled(['a1', 'a2', 'a3'], 'loyalty');
    });
    expect(selected).toEqual(['a2', 'a3']); // the expired grant falls back to the (free) plan: off
    expect(calls.n.perStore).toBe(0);
  });

  it('an add-on term that has ended, or one not started yet (chained), unlocks nothing', async () => {
    const day = 86_400_000;
    calls.addons.set('b1', [
      {
        storeId: 'b1',
        planCode: 'addon:feature:loyalty',
        forPeriodEnd: new Date(Date.now() - day),
      },
    ]);
    calls.addons.set('b2', [
      // a term chained behind a running one: it starts at forPeriodEnd - 30 days, which is still ahead
      {
        storeId: 'b2',
        planCode: 'addon:feature:loyalty',
        forPeriodEnd: new Date(Date.now() + 40 * day),
      },
    ]);
    let selected: string[] = ['x'];
    await withSweepScope(async () => {
      await featureService.prefetchStoreFeatures(['b1', 'b2']);
      selected = await featureService.selectEnabled(['b1', 'b2'], 'loyalty');
    });
    expect(selected).toEqual([]);
  });
});
