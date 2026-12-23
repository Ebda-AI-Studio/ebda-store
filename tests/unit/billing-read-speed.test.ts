/**
 * `GET /stores/:id/billing` answered in 2.3 to 5.1 s on the live admin (2026-12-22). Its reads ran one after the other;
 * they do not need each other, so they start together. `?view=plan` is for a screen that only names the plan: one read.
 * Nothing is cached: a payment must show on the very next request.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  started: [] as string[],
  release: [] as Array<() => void>,
  held: false,
}));

/** A read that answers at once, or waits until the test lets it go. */
const read = <T>(name: string, value: T) =>
  vi.fn(() => {
    h.started.push(name);
    if (!h.held) return Promise.resolve(value);
    return new Promise<T>(resolve => h.release.push(() => resolve(value)));
  });

const entitlements = {
  planCode: 'growth',
  planNameEn: 'Growth',
  planNameAr: 'النمو',
  subscribedPlanCode: 'growth',
  featureTier: 'growth',
  status: 'active',
  currentPeriodEnd: null,
  trialEndsAt: null,
  cancelAtPeriodEnd: false,
  limits: { maxProducts: 500 },
  ordersOverLimitMonth: null,
};

const reads = {
  payable: read('payable', undefined),
  usage: read('usage', { entitlements, usage: { maxProducts: 3 } }),
  plans: read('plans', [{ code: 'growth' }]),
  billing: read('billing', { billingInterval: 'monthly' }),
  store: read('store', { status: 'active' }),
  entitlements: read('entitlements', entitlements),
};

const pass = (_q: unknown, _s: unknown, next: () => void) => next();
vi.mock('@api/middleware/auth', () => ({
  authenticate: pass,
  authorize: () => pass,
  rejectImpersonated: pass,
}));
vi.mock('@api/middleware/require-mfa', () => ({ requireMfaEnrolled: pass }));
vi.mock('@api/middleware/store-access', () => ({ requireStoreAccess: pass }));
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,

  uploadLimiter: pass,
  dailyUploadLimiter: pass,
  auditLog: vi.fn(),
}));
vi.mock('@api/routes/addons.routes', async () => ({
  default: (await import('express')).Router(),
}));
vi.mock('@api/services/billing', () => ({
  STUB_WEBHOOK_SECRET: 'x',
  StubBillingProvider: class {},
  getBillingProvider: () => ({ name: 'stub' }),
}));
vi.mock('@api/services/billing/subscription-billing.service', () => ({
  getSubscriptionBillingState: reads.billing,
}));
vi.mock('@api/services/billing/account.service', () => ({ assertPayableStore: reads.payable }));
vi.mock('@api/services/payment-providers/instapay-receipt.service', () => ({
  InstapayReceiptService: {},
  toReceiptView: vi.fn(),
}));
vi.mock('@api/services/plan-limit.service', () => ({ getUsageSummary: reads.usage }));
vi.mock('@api/services/plan-entitlements', () => ({ getEntitlements: reads.entitlements }));
vi.mock('@api/services/plan.service', () => ({ planService: { listPlans: reads.plans } }));
vi.mock('@api/config', () => ({ config: {} }));
vi.mock('@ebda/database', () => ({
  prisma: { store: { findUnique: reads.store } },
  withStore: vi.fn(),
}));

const { default: router } = await import('@api/routes/billing.routes');

function get(query: Record<string, string> = {}) {
  const layer = (router as any).stack.find(
    (l: any) => l.route?.path === '/' && l.route.methods.get
  );
  const handler = layer.route.stack.at(-1).handle;
  let body: any;
  let failed: unknown;
  const done = Promise.resolve(
    handler(
      { params: { storeId: 's1' }, query },
      { json: (b: unknown) => (body = b) },
      (err: unknown) => (failed = err)
    )
  ).then(() => ({ data: body?.data, failed }));
  return done;
}

beforeEach(() => {
  h.started.length = 0;
  h.release.length = 0;
  h.held = false;
});

describe('GET /stores/:id/billing', () => {
  it('starts every independent read before any of them answers', async () => {
    h.held = true;
    const answer = get();
    await new Promise(r => setTimeout(r, 0));
    expect([...h.started].sort()).toEqual(['billing', 'payable', 'plans', 'store', 'usage']);
    h.release.forEach(release => release());
    await answer;
  });

  it('answers the same fields as before', async () => {
    const { data, failed } = await get();
    expect(failed).toBeUndefined();
    expect(data).toEqual({
      plan: {
        code: 'growth',
        nameEn: 'Growth',
        nameAr: 'النمو',
        subscribedPlanCode: 'growth',
        featureTier: 'growth',
      },
      subscription: {
        status: 'active',
        currentPeriodEnd: null,
        trialEndsAt: null,
        cancelAtPeriodEnd: false,
      },
      limits: { maxProducts: 500 },
      usage: { maxProducts: 3 },
      ordersOverLimitMonth: null,
      availablePlans: [{ code: 'growth' }],
      billing: { billingInterval: 'monthly' },
      provider: 'stub',
      payOnStore: null,
      payOnStoreIncluded: false,
      storeStatus: 'active',
    });
  });

  it('?view=plan reads the plan once and nothing else', async () => {
    const { data } = await get({ view: 'plan' });
    expect(h.started).toEqual(['entitlements']);
    expect(data).toEqual({
      plan: {
        code: 'growth',
        nameEn: 'Growth',
        nameAr: 'النمو',
        subscribedPlanCode: 'growth',
        featureTier: 'growth',
      },
    });
  });

  it('the plan row on Settings and Features asks for that short answer', () => {
    const row = readFileSync(
      resolve(process.cwd(), 'apps/admin/src/components/billing/SubscriptionPlanRow.tsx'),
      'utf8'
    );
    expect(row).toContain('/billing?view=plan');
  });
});
