/**
 * Route-level tests for the listing page's card-offer endpoint:
 * `POST /public/:storeId/promotions/card-offers`.
 *
 * Same app-bootstrap pattern as tests/unit/promotion-preview-route.test.ts: a minimal Express app mounting only
 * promotion.routes, with auth / store-access / rate-limit middleware stubbed. The service runs for real; only the
 * database client is faked, so this pins the HTTP contract (one body of ids in, one offers map out) and the cap.
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import express, { type Express } from 'express';
import request from 'supertest';

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    promotion: { findMany: vi.fn() },
    product: { findMany: vi.fn() },
  },
}));

vi.mock('@ebda/database', () => ({
  prisma: mockPrisma,
  runInTenantContext: (_storeId: string, fn: () => unknown) => fn(),
}));

vi.mock('@api/middleware/auth', () => ({
  authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
  authorize:
    (..._roles: string[]) =>
    (_req: unknown, _res: unknown, next: () => void) =>
      next(),
  optionalAuthenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
  customerUserId: () => undefined,
}));

vi.mock('@api/middleware/store-access', () => ({
  requireStoreAccess: (_req: unknown, _res: unknown, next: () => void) => next(),
  checkStoreAccess: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,
  adminReadLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  promotionPreviewLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  promotionBrowsePreviewLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  publicTenantLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('@api/services/price-resolver.service', async () =>
  (await import('../helpers/retail-price-resolver')).retailPriceResolverModule()
);

let app: Express;

async function buildApp(): Promise<Express> {
  const { default: promotionRouter } = await import('@api/routes/promotion.routes');
  const { errorHandler } = await import('@api/middleware/error-handler');
  const server = express();
  server.use(express.json());
  server.use('/api/v1/stores', promotionRouter);
  server.use(errorHandler);
  return server;
}

const STORE_ID = '11111111-1111-1111-1111-111111111111';
const PRODUCTS = [{ id: 'p1', price: 5000, categories: [{ categoryId: 'c1' }] }];

function promo(overrides: Record<string, unknown> = {}) {
  return {
    id: 'promo',
    name: 'Buy one get one',
    nameAr: 'اشتري واحد وخد واحد مجانًا',
    buyOneGetOneFree: true,
    buyOneGetOneMixProducts: false,
    priority: 0,
    type: 'fixed',
    value: 0,
    maxDiscount: null,
    customerGroupId: null,
    firstOrderOnly: false,
    minOrderAmount: null,
    minQuantity: null,
    scopeProductIds: [],
    scopeCategoryIds: ['c1'],
    createdAt: new Date(),
    startsAt: null,
    expiresAt: null,
    ...overrides,
  };
}

describe('POST /public/:storeId/promotions/card-offers', () => {
  beforeAll(async () => {
    app = await buildApp();
  });

  afterEach(() => vi.clearAllMocks());

  it('answers the whole page from one promotions query', async () => {
    mockPrisma.product.findMany.mockResolvedValue(PRODUCTS);
    mockPrisma.promotion.findMany.mockResolvedValue([promo()]);

    const res = await request(app)
      .post(`/api/v1/stores/public/${STORE_ID}/promotions/card-offers`)
      .send({ productIds: ['p1'] });

    expect(res.status).toBe(200);
    expect(res.body.data.offers).toEqual({
      p1: { name: 'Buy one get one', nameAr: 'اشتري واحد وخد واحد مجانًا', buyOneGetOneFree: true },
    });
    expect(mockPrisma.promotion.findMany).toHaveBeenCalledTimes(1);
  });

  it('leaves a product outside every scoped offer without an entry', async () => {
    mockPrisma.product.findMany.mockResolvedValue([
      { id: 'p1', price: 5000, categories: [{ categoryId: 'c1' }] },
      { id: 'p2', price: 5000, categories: [{ categoryId: 'c9' }] },
    ]);
    mockPrisma.promotion.findMany.mockResolvedValue([promo()]);

    const res = await request(app)
      .post(`/api/v1/stores/public/${STORE_ID}/promotions/card-offers`)
      .send({ productIds: ['p1', 'p2'] });

    expect(res.status).toBe(200);
    expect(Object.keys(res.body.data.offers)).toEqual(['p1']);
  });

  it('refuses a page larger than the cap instead of answering part of it', async () => {
    const res = await request(app)
      .post(`/api/v1/stores/public/${STORE_ID}/promotions/card-offers`)
      .send({ productIds: Array.from({ length: 121 }, (_, i) => `p${i}`) });

    expect(res.status).toBe(400);
    expect(mockPrisma.promotion.findMany).not.toHaveBeenCalled();
  });

  it('refuses a body with no ids', async () => {
    const res = await request(app)
      .post(`/api/v1/stores/public/${STORE_ID}/promotions/card-offers`)
      .send({});
    expect(res.status).toBe(400);
  });
});
