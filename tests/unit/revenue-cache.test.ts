/**
 * STORE-QA-74 / Ruling REVENUE-CACHE-1: every money write that can change a counted sale drops the cached revenue figures
 * (analytics dashboard payload = finance "Net sales" + KPIs, customers spend strip). Driver: the money-op classification over the
 * REAL op list of the Durable Object (`MONEY_OP_NAMES`) and the invalidator over a stubbed public-cache. The end-to-end proof
 * (refund -> NEXT read, on a real Durable Object store) is `apps/api/workers-test/merchant-orders-do.test.ts` "STORE-QA-74".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MONEY_OP_NAMES } from '../../packages/repo/src/do/money-ops';

const h = vi.hoisted(() => ({ prefix: vi.fn(), customers: vi.fn() }));
vi.mock('@api/lib/public-cache', () => ({
  invalidateCachedPrefix: h.prefix,
  invalidateCustomersCache: h.customers,
}));
vi.mock('@api/lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import {
  analyticsDashboardPrefix,
  NON_REVENUE_MONEY_OPS,
  invalidateStoreRevenueCaches,
  moneyOpMayChangeRevenue,
} from '@api/lib/revenue-cache';

beforeEach(() => {
  h.prefix.mockReset().mockResolvedValue(undefined);
  h.customers.mockReset().mockResolvedValue(undefined);
});

describe('moneyOpMayChangeRevenue: classification over the real op list', () => {
  const mustInvalidate = [
    'confirmPayment',
    'cancel',
    'orderStatus',
    'paymentWebhook',
    'refundBegin',
    'refundComplete',
    'refundBook',
    'instapayRefundRecord',
    'manualRefundRecord',
    'returnFinish',
    'returnCreate',
    'codMarkPaid',
    'createAdminOrder',
    'backorderCancel',
    'journalRefund',
  ];
  it.each(mustInvalidate)('%s is a revenue write and is registered as a money op', op => {
    expect(MONEY_OP_NAMES).toContain(op);
    expect(moneyOpMayChangeRevenue(op)).toBe(true);
  });

  it('reads never invalidate', () => {
    for (const op of [
      'analyticsPeriod',
      'analyticsNetRevenue',
      'searchOrders',
      'trialBalance',
      'stockValue',
    ])
      expect(moneyOpMayChangeRevenue(op)).toBe(false);
  });

  it('a platform figure (doMetric) is a read: asking 500 stores must not clear the caches of 500 stores', () => {
    expect(MONEY_OP_NAMES).toContain('doMetric');
    expect(moneyOpMayChangeRevenue('doMetric')).toBe(false);
    expect(moneyOpMayChangeRevenue('doMetricReset')).toBe(true); // the exact name only, never a prefix
  });

  // one test per op class: a non-revenue write is a registered money op and drops neither the dashboard nor the customers cache
  it.each(Object.entries(NON_REVENUE_MONEY_OPS))(
    'non-revenue class %s never invalidates the revenue caches',
    (_class, ops) => {
      for (const op of ops) {
        expect(MONEY_OP_NAMES, op).toContain(op);
        expect(moneyOpMayChangeRevenue(op), op).toBe(false);
      }
    }
  );

  it('writes that change an order, a payment, a refund or a customer still invalidate', () => {
    for (const op of [
      'confirmPayment',
      'cancel',
      'orderStatus',
      'createAdminOrder',
      'refundComplete',
      'returnFinish',
      'codMarkPaid',
      'walletEntry',
      'orderAnonymize',
      'eraseShopper',
    ])
      expect(moneyOpMayChangeRevenue(op), op).toBe(true);
  });

  it('the guest checkout hot path is the one documented bounded-stale write', () => {
    expect(moneyOpMayChangeRevenue('createOrder')).toBe(false);
  });

  it('every op that is neither a read nor createOrder invalidates (a new write op is covered by default)', () => {
    const silent = MONEY_OP_NAMES.filter(op => !moneyOpMayChangeRevenue(op));
    // the ONLY silent ops are reads and the documented createOrder: a new op name must not slip into this list unreviewed
    const listed = new Set<string>(Object.values(NON_REVENUE_MONEY_OPS).flat());
    for (const op of silent)
      expect(
        listed.has(op) ||
          /^(analytics|search|loyalty(CustomerPoints|History|Members|Stats|StoreTransactions|ImportState)$|receipt(Get|List)$|trialBalance$|periodGlCredits$|accountTotals$|stockValue$|quoteOrder$|paymentIndexCheck$|doMetric$|createOrder$)/.test(
            op
          ),
        op
      ).toBe(true);
  });
});

describe('invalidateStoreRevenueCaches', () => {
  it("drops the store's analytics dashboard prefix AND the customers snapshot", async () => {
    await invalidateStoreRevenueCaches('s1');
    expect(h.prefix).toHaveBeenCalledWith(analyticsDashboardPrefix('s1'));
    expect(analyticsDashboardPrefix('s1')).toBe('analytics:dashboard:s1:');
    expect(h.customers).toHaveBeenCalledWith('s1');
  });

  it('never throws: a Redis outage must not fail the write that already committed', async () => {
    h.prefix.mockRejectedValue(new Error('redis down'));
    await expect(invalidateStoreRevenueCaches('s1')).resolves.toBeUndefined();
    expect(h.customers).toHaveBeenCalled();
  });

  it('a synchronously throwing invalidator never fails the caller either', async () => {
    h.customers.mockImplementation(() => {
      throw new Error('boom');
    });
    await expect(invalidateStoreRevenueCaches('s1')).resolves.toBeUndefined();
  });
});

describe('a failing import of the cache module never fails the money op', () => {
  it('invalidateStoreRevenueCaches swallows a throwing dynamic import and logs it', async () => {
    vi.resetModules();
    vi.doMock('@api/lib/public-cache', () => {
      throw new Error('module failed to load');
    });
    const logger = (await import('@api/lib/logger')).default;
    const { invalidateStoreRevenueCaches: inv } = await import('@api/lib/revenue-cache');
    await expect(inv('s1')).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalled();
    vi.doUnmock('@api/lib/public-cache');
  });
});
