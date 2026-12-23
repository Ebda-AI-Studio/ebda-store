/**
 * RETURN-REASON-88-1222: a shopper's return needs no reason (the returns page says "without giving a
 * reason"). Both shopper routes, the signed-in one and the guest one, take a request with no reason or a
 * blank one and hand the service an empty string, which the store's row holds.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { create, createForGuest } = vi.hoisted(() => ({
  create: vi.fn(),
  createForGuest: vi.fn(),
}));

vi.mock('@ebda/database', () => ({ prisma: {}, SlugEntityType: {} }));
vi.mock('@api/lib/store-scoped-read', () => ({
  readInStoreContext: (_id: string, fn: () => unknown) => fn(),
}));
vi.mock('@api/config', () => ({
  config: { webUrl: 'https://ebda.app', apiUrl: 'https://api.ebda.app' },
}));
vi.mock('@api/lib/product-feed', () => ({ buildProductFeed: vi.fn() }));
vi.mock('@api/lib/public-cache', () => ({
  getCached: (_key: string, _ttl: number, fn: () => unknown) => fn(),
  boundedCacheKey: (p: string, k: string) => p + k,
  invalidateCachedPrefix: vi.fn(),
}));
vi.mock('@api/lib/edge-cache', () => ({ setEdgeCache: vi.fn(), setBuyerPrivate: vi.fn() }));
vi.mock('@api/services/feature.service', () => ({
  featureService: { isFeatureEnabled: vi.fn().mockResolvedValue(false) },
}));
vi.mock('@api/services/product.service', () => ({ ProductService: {} }));
vi.mock('@api/services/bundle.service', () => ({
  listSellableBundles: vi.fn(),
  withinSaleWindow: vi.fn(),
  nextSaleWindowBoundarySeconds: vi.fn(),
  describeBundleContents: vi.fn(),
}));
vi.mock('@api/utils/store-helpers', () => ({
  getStoreIdFromRequest: vi.fn().mockResolvedValue('store-1'),
  getAuthUser: vi.fn(),
}));
vi.mock('@api/lib/search/embed-budget', () => ({
  queryBudgetSpent: () => false,
  queryBudgetSpentUntil: () => 0,
  searcherFromIp: () => 'ip',
}));
vi.mock('@api/lib/search/embedding-provider', () => ({ semanticSearchEnabled: () => false }));
vi.mock('@api/services/search-log.service', () => ({
  claimSearcherSearch: vi.fn(),
  recordSearch: vi.fn(),
}));
vi.mock('@api/lib/after-tenant-commit', () => ({ deferAfterTenantCommit: vi.fn() }));
vi.mock('@api/middleware/security', async () => {
  const pass = (_req: unknown, _res: unknown, next: () => void) => next();
  return {
    ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,

    publicLimiter: pass,
    publicTenantLimiter: pass,
    storeResolveLimiter: pass,
    storeMissLimiter: pass,
    publicSearchLimiter: pass,
    whenSearching: () => pass,
    cartLimiter: pass,
    couponAttemptLimiter: pass,
    checkoutWriteLimiter: pass,
    guestReturnIpLimiter: pass,
    guestReturnOrderLimiter: pass,
    writeLimiter: pass,
    newsletterLimiter: pass,
    viewIngestLimiter: pass,
    auditLog: vi.fn(),
  };
});
vi.mock('@api/middleware/auth', () => {
  const pass = (_req: unknown, _res: unknown, next: () => void) => next();
  return {
    authenticate: pass,
    optionalAuthenticate: pass,
    rejectImpersonated: pass,
    customerUserId: () => 'customer-1',
  };
});
vi.mock('@api/middleware/store-access', () => ({
  requireStoreAccess: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireCustomerStoreMatch: (_req: unknown, _res: unknown, next: () => void) => next(),
  checkStoreAccess: vi.fn().mockResolvedValue(true),
}));
vi.mock('@api/middleware/feature-gate', () => ({
  requireFeature: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('@api/services/return.service', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, ReturnService: { create, createForGuest } };
});
vi.mock('@api/services/cart.service', () => ({ CartService: {} }));
vi.mock('@api/services/order.service', () => ({ OrderService: {} }));
vi.mock('@api/services/invoice.service', () => ({ InvoiceService: {} }));
vi.mock('@api/services/email.service', () => ({ EmailService: {} }));
vi.mock('@api/services/slug-redirect.service', () => ({
  resolveSlugRedirect: vi.fn(),
  resolveSlugRedirectCached: vi.fn(),
}));
vi.mock('@api/services/view-ingest.service', () => ({ recordProductView: vi.fn() }));
vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import publicRoutes from '@api/routes/public.routes';
import returnRoutes from '@api/routes/return.routes';

type Handler = (req: unknown, res: unknown, next: (e?: unknown) => void) => Promise<void>;
type Router = {
  stack: Array<{
    route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> };
  }>;
};

function postHandler(router: unknown, path: string): Handler {
  const layer = (router as Router).stack.find(l => l.route?.path === path && l.route.methods.post);
  if (!layer?.route) throw new Error(`POST ${path} not found`);
  return layer.route.stack[layer.route.stack.length - 1].handle as Handler;
}

async function post(router: unknown, path: string, body: Record<string, unknown>) {
  const out: { status?: number; error?: unknown } = {};
  const res = { status: (c: number) => ((out.status = c), res), json: () => res };
  const req = { params: { storeId: 'store-1' }, body, headers: {}, get: () => undefined };
  await postHandler(router, path)(req, res, e => (out.error = e));
  return out;
}

const ORDER = '11111111-1111-4111-8111-111111111111';
const signedIn = { orderId: ORDER, type: 'return', bundleGroupIds: [ORDER] };
const guest = { orderNumber: 'EB-1', phone: '01012345678', type: 'return' };

beforeEach(() => {
  create.mockReset().mockResolvedValue({ id: 'r1', returnNumber: 'RET-1', status: 'pending' });
  createForGuest.mockReset().mockResolvedValue({ returnNumber: 'RET-2', status: 'pending' });
});

describe.each([
  ['no reason', {}],
  ['a blank reason', { reason: '' }],
])('a return with %s', (_name, reason) => {
  it('is taken from a signed-in shopper', async () => {
    const out = await post(returnRoutes, '/', { ...signedIn, ...reason });
    expect(out).toEqual({ status: 201 });
    expect(create).toHaveBeenCalledWith('store-1', expect.objectContaining({ reason: '' }));
  });

  it('is taken from a guest', async () => {
    const out = await post(publicRoutes, '/returns/guest', { ...guest, ...reason });
    expect(out).toEqual({ status: 201 });
    expect(createForGuest).toHaveBeenCalledWith('store-1', expect.objectContaining({ reason: '' }));
  });
});
