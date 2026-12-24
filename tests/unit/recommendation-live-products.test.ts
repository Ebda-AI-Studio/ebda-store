/**
 * A recommended product is one a shopper can open. An archived product was shown under "bought together" and
 * "you may also like" on the live product page and its link answered 404 (2026-12-22): the relation filters asked for
 * the audience only.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@ebda/database', () => ({
  hasTenantContext: () => false,
  currentTenantGucs: () => undefined,
  runInTenantContext: (_storeId: string, fn: () => unknown) => fn(),
  prisma: {
    productRelation: { findMany: vi.fn().mockResolvedValue([]) },
    frequentlyBoughtTogether: { findMany: vi.fn().mockResolvedValue([]) },
    aiRecommendation: { findMany: vi.fn().mockResolvedValue([]) },
    product: { findMany: vi.fn().mockResolvedValue([]) },
    productCategory: { findMany: vi.fn().mockResolvedValue([]) },
  },
}));
vi.mock('../../apps/api/src/services/redis.service', () => ({
  redis: { get: vi.fn().mockResolvedValue(null), set: vi.fn(), delete: vi.fn() },
}));
vi.mock('../../apps/api/src/services/store.service', () => ({
  StoreService: { getById: vi.fn(async () => ({ settings: {} })) },
}));
vi.mock('../../apps/api/src/lib/recommendations/similar-products', () => ({
  similarProductIds: vi.fn(async () => ({ ids: [], degraded: false })),
}));
vi.mock('../../apps/api/src/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { prisma } from '@ebda/database';
import { recommendationService } from '../../apps/api/src/services/recommendation.service';

const LIVE = { audience: 'public', status: 'active', deletedAt: null };
const db = prisma as any;

/** Every `targetProduct` / `product1` / `product2` filter any read was given. */
function relationFilters(): unknown[] {
  return [db.productRelation, db.aiRecommendation, db.frequentlyBoughtTogether]
    .flatMap(model => model.findMany.mock.calls)
    .flatMap(([args]) =>
      ['targetProduct', 'product1', 'product2'].flatMap(key =>
        args.where[key] ? [args.where[key]] : []
      )
    );
}

describe('recommended products are active, not deleted and for this audience', () => {
  it('on the product page', async () => {
    vi.clearAllMocks();
    await recommendationService.getProductRecommendations('s1', 'p1');
    const filters = relationFilters();
    expect(filters).toHaveLength(5); // picks, AI, bought together (both ends), upsell
    for (const f of filters) expect(f).toEqual(LIVE);
  });

  it('in the cart', async () => {
    vi.clearAllMocks();
    await recommendationService.getCartRecommendations('s1', ['p1']);
    const filters = relationFilters();
    expect(filters).toHaveLength(3); // picks, bought together (both ends)
    for (const f of filters) expect(f).toEqual(LIVE);
  });

  it('no API read filters a recommended product by audience alone', () => {
    const root = join(__dirname, '../../apps/api/src');
    const bad = (readdirSync(root, { recursive: true }) as string[])
      .filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .filter(f =>
        /(targetProduct|product1|product2):\s*visibleProductWhere\(\)/.test(
          readFileSync(join(root, f), 'utf8')
        )
      );
    expect(bad).toEqual([]);
  });
});
