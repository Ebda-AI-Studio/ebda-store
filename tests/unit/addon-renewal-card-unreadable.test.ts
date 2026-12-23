/**
 * Add-on renewal with a stored card that cannot be read: nothing is claimed or charged, and one alert says so without
 * ever calling an earlier attempt "not charged". Every import of the renewal is a fake here.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  due: [] as any[],
  bad: new Set<string>(),
  prior: null as { status: string } | null,
  lookupFails: false,
  lookups: [] as unknown[],
  claim: vi.fn(async (_input: { storeId: string }) => 'ev1'),
  charge: vi.fn(async (_args: unknown) => ({ settled: 'succeeded' })),
  alert: vi.fn(async (_opts: { level: string; body: string }) => undefined),
}));

vi.mock('@ebda/database', () => ({
  prisma: {},
  withStore: async (storeId: string, fn: (tx: unknown) => unknown) =>
    fn({
      storeSubscription: {
        findUnique: async () => ({
          id: `sub-${storeId}`,
          status: 'active',
          provider: 'kashier',
          providerPaymentMethodRef: `enc:${storeId}`,
        }),
      },
      billingEvent: {
        findFirst: async (query: { where: unknown }) => {
          h.lookups.push(query.where);
          if (h.lookupFails) throw new Error('database down');
          return h.prior;
        },
      },
    }),
}));
vi.mock('../../apps/api/src/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('../../apps/api/src/lib/jobs/store-gone', () => ({ isStoreGoneError: () => false }));
vi.mock('../../apps/api/src/services/encryption.service', () => ({
  encryption: {
    decrypt: (ref: string) => {
      if (h.bad.has(ref.slice(4))) throw new Error('bad token');
      return 'card-token';
    },
  },
}));
vi.mock('../../apps/api/src/services/feature.service', () => ({
  featureService: { resolveWithoutAddons: async () => ({}) },
}));
vi.mock('../../apps/api/src/services/redis.service', () => ({
  redis: {
    isAvailable: () => true,
    getClient: () => ({
      set: async () => 'OK',
      get: async (key: string) => (key.includes('renewal_upcoming') ? '1' : null),
    }),
  },
}));
vi.mock('../../apps/api/src/services/platform/billing-d1', () => ({
  acrossBilling: async () => [{ value: h.due }],
}));
vi.mock('../../apps/api/src/services/billing/index', () => ({
  getBillingProvider: () => ({ name: 'kashier' }),
}));
vi.mock('../../apps/api/src/services/billing/charge-amount', () => ({
  chargeFor: async () => ({ totalMinor: 100 }),
}));
vi.mock('../../apps/api/src/services/billing/account.service', () => ({
  isBillableStoreId: async () => true,
}));
vi.mock('../../apps/api/src/services/billing/billing-notify', () => ({
  runBillingEffects: async () => undefined,
}));
vi.mock('../../apps/api/src/services/billing/subscription-billing.service', () => ({
  claimEvent: h.claim,
  chargeAndSettle: h.charge,
}));
vi.mock('../../apps/api/src/services/billing/addon-grant', () => ({
  isTermCancelled: async () => false,
  activeAddons: async () => [],
}));
vi.mock('../../apps/api/src/services/billing/support-off', () => ({
  hasActiveSupportOff: async () => false,
}));
vi.mock('../../apps/api/src/services/alerts.service', () => ({ sendAlert: h.alert }));

import {
  ADDON_CATALOG,
  ADDON_PLAN_PREFIX,
} from '../../apps/api/src/services/billing/addon-catalog';
import { renewDueAddons } from '../../apps/api/src/services/billing/addon-renewal';

const NOW = new Date('2027-03-01T12:00:00Z');
const sku = Object.keys(ADDON_CATALOG).find(k => k.startsWith('feature:'))!;
const term = (storeId: string) => ({
  id: `term-${storeId}`,
  storeId,
  planCode: `${ADDON_PLAN_PREFIX}${sku}`,
  forPeriodEnd: new Date(NOW.getTime() + 12 * 3_600_000),
  amountMinor: 100,
  provider: 'kashier',
});

describe('add-on renewal with an unreadable card', () => {
  beforeEach(() => {
    h.due = [term('s1')];
    h.bad = new Set(['s1']);
    h.prior = null;
    h.lookupFails = false;
    h.lookups = [];
    h.claim.mockClear();
    h.charge.mockClear();
    h.alert.mockClear();
  });
  const body = () => h.alert.mock.calls[0][0].body;

  it('claims and charges nothing, and says this run sent no charge', async () => {
    await renewDueAddons(NOW);

    expect(h.claim).not.toHaveBeenCalled();
    expect(h.charge).not.toHaveBeenCalled();
    expect(h.alert).toHaveBeenCalledTimes(1);
    expect(body()).toContain('s1: this run sent no charge');
    expect(body()).toContain('2027-03-05');
    expect(body()).toContain('check the provider');
    // the earlier attempt is looked for under this term's own key, in this store
    const end = term('s1').forPeriodEnd.toISOString();
    expect(h.lookups).toEqual([{ storeId: 's1', idempotencyKey: `addon-renew:s1:${sku}:${end}` }]);
  });

  it('claims and charges once on the next run after the card can be read again', async () => {
    await renewDueAddons(NOW);
    h.bad = new Set();

    await expect(renewDueAddons(NOW)).resolves.toBe(1);

    expect(h.claim).toHaveBeenCalledTimes(1);
    expect(h.charge).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['is still pending', () => (h.prior = { status: 'pending' })],
    ['cannot be looked up', () => (h.lookupFails = true)],
  ])('never says "no charge" when an earlier attempt %s', async (_name, arrange) => {
    arrange();

    await renewDueAddons(NOW);

    expect(body()).toContain('outcome unknown');
    expect(body()).not.toContain('sent no charge');
  });

  it('stays silent when the term was already settled', async () => {
    h.prior = { status: 'succeeded' };

    await renewDueAddons(NOW);

    expect(h.alert).not.toHaveBeenCalled();
    expect(h.claim).not.toHaveBeenCalled();
  });

  it('still charges the other stores, and sends one alert for the run', async () => {
    h.due = [term('s1'), term('s2'), term('s3')];
    h.bad = new Set(['s1', 's3']);

    await expect(renewDueAddons(NOW)).resolves.toBe(1);

    expect(h.claim).toHaveBeenCalledTimes(1);
    expect(h.claim.mock.calls[0][0].storeId).toBe('s2');
    expect(h.alert).toHaveBeenCalledTimes(1);
    expect(body()).toContain('2 renewal(s)');
    expect(body()).not.toContain('card-token');
  });

  it('sends one alert when every card is unreadable, and says how many are not listed', async () => {
    h.due = Array.from({ length: 30 }, (_, i) => term(`s${i}`));
    h.bad = new Set(h.due.map(t => t.storeId));

    await renewDueAddons(NOW);

    expect(h.claim).not.toHaveBeenCalled();
    expect(h.alert).toHaveBeenCalledTimes(1);
    expect(body()).toContain('30 renewal(s)');
    expect(body()).toContain('10 more in the log');
  });
});
