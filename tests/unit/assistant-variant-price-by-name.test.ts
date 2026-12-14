/**
 * "Set size 7 of the plain ring to 650" (English, Arabic, Franco): the sentence offers find_product and variant_update, find_product (its REAL read:
 * product-lookup -> ProductService.list, then VariantService) returns the variant id AND title, and variant_update prepares the card for that variant.
 *
 * The product list is mocked with the keys the REAL list returns (the row without `_count`, plus `variantCount` and `totalInventory`; NO `variants`,
 * the list loads only the count). An earlier test passed because its stub handed back a `variants` array the real search never carries.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { selectTools, type TurnCtx } from '@ebda/shared/smart-layer';

const m = vi.hoisted(() => ({
  list: vi.fn(),
  getById: vi.fn(),
  getProductVariants: vi.fn(),
  featureEnabled: vi.fn(),
}));
vi.mock(
  '../../apps/api/src/smart-layer/identity-reads',
  () => import('../helpers/assistant-identity-reads')
);
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: vi.fn(),
  storeSmartLayer: vi.fn(),
  storeRepo: vi.fn(),
}));
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => undefined }));
vi.mock('@api/lib/search/embedding-provider', () => ({ getEmbeddingProvider: () => null }));
vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/services/feature.service', () => ({
  featureService: { isFeatureEnabled: m.featureEnabled },
}));
vi.mock('@api/lib/store-scoped-read', () => ({
  readInStoreContext: async (_s: string, fn: () => Promise<unknown>) => fn(),
  runInStoreTenantContext: async (_s: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock('@api/services/product-faq.service', () => ({
  listProductFaqs: vi.fn(),
  createProductFaq: vi.fn(),
  deleteProductFaq: vi.fn(),
}));
vi.mock('@api/services/product-tags.service', () => ({
  getProductTags: vi.fn(),
  applyProductTags: vi.fn(),
}));
vi.mock('@api/routes/product.routes', async () => {
  const { z } = await import('zod/v3');
  return {
    updateProductSchema: z.object({}).passthrough(),
    createProductSchemaChecked: z.object({}).passthrough(),
  };
});

import { ProductService } from '@api/services/product.service';
import { VariantService } from '@api/services/variant.service';
import { changeTools } from '@api/smart-layer/tools/change-tools';
import { readTools } from '@api/smart-layer/tools/read.tools';
import { loadStoreRegistry, storeRegistry } from '@api/smart-layer/registry';

await loadStoreRegistry();
const registry = storeRegistry();
const tools = [
  ...readTools({
    helpSearch: async () => [],
    registry,
    assistantCapability: 'ai.merchant-assistant',
  }),
  ...changeTools(),
];
const S = '11111111-1111-4111-8111-111111111111';
const ctx: TurnCtx = {
  product: 'store',
  storeId: S,
  userId: 'u1',
  role: 'store_admin',
  locale: 'en',
  now: 1_800_000_000_000,
  conversationId: 'c1',
  releaseId: 'r',
};
const SENTENCES = [
  'set size 7 of the plain ring to 650',
  'خلي مقاس 7 من الخاتم السادة بـ 650',
  '5ali maqas 7 mn el khatem el sada be 650',
];
// what ProductService.list returns for a product with variants: the count, never the variants
const RING_LISTED = {
  id: 'ring1',
  name: 'Plain ring',
  nameAr: 'خاتم سادة',
  price: 50000,
  status: 'active',
  images: [{ url: 'https://cdn.example/ring.jpg' }],
  categories: [],
  totalInventory: 12,
  variantCount: 3,
};
const VARIANTS = {
  product: { id: 'ring1', name: 'Plain ring', price: 50000 },
  options: [],
  variants: [
    { id: 'v6', title: 'Size 6', price: 60000, compareAtPrice: null, sku: null, isActive: true },
    { id: 'v7', title: 'Size 7', price: 62000, compareAtPrice: null, sku: null, isActive: true },
    { id: 'v8', title: 'Size 8', price: null, compareAtPrice: null, sku: null, isActive: true },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  m.featureEnabled.mockResolvedValue(true);
  m.list.mockResolvedValue({ products: [RING_LISTED], meta: { total: 1 } });
  m.getById.mockResolvedValue({ ...RING_LISTED, variants: VARIANTS.variants });
  m.getProductVariants.mockResolvedValue(VARIANTS);
  // the real classes; only the database-facing statics are replaced
  vi.spyOn(ProductService, 'list').mockImplementation(m.list as never);
  vi.spyOn(ProductService, 'getById').mockImplementation(m.getById as never);
  vi.spyOn(VariantService, 'getProductVariants').mockImplementation(m.getProductVariants as never);
});

describe('the list the mock stands for really has no variants', () => {
  it('the real list selects only the variant COUNT (so the search must read the variants itself)', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(
      join(__dirname, '../../apps/api/src/services/product.service.ts'),
      'utf8'
    );
    const list = src.slice(src.indexOf('static async list('));
    const head = list.slice(0, list.indexOf('withTotalInventory'));
    expect(head).toContain('_count');
    expect(/variants:\s*\{\s*(select|include|orderBy|where)/.test(head)).toBe(false);
  });
});

describe.each(SENTENCES)('%s', sentence => {
  it('offers find_product and variant_update', () => {
    const offered = selectTools(sentence, tools, registry, {
      mode: 'act',
      untrustedInContext: false,
    }).map(t => t.name);
    expect(offered).toContain('find_product');
    expect(offered).toContain('variant_update');
  });
});

describe('find_product through the real search', () => {
  const find = async (query: string) => {
    const t = tools.find(x => x.name === 'find_product')!;
    return (await t.read!(ctx, t.args.parse({ query }) as never)) as {
      needsChoice: boolean;
      matches: Array<Record<string, unknown>>;
    };
  };
  it('returns each variant with its id, its title ("Size 7") and its price in words', async () => {
    const r = await find('Plain ring');
    expect(m.list).toHaveBeenCalled();
    expect(m.getProductVariants).toHaveBeenCalledWith(S, 'ring1');
    expect(r.matches[0]).toMatchObject({
      id: 'ring1',
      variantCount: 3,
      variants: [
        { id: 'v6', title: 'Size 6', price: '600 EGP' },
        { id: 'v7', title: 'Size 7', price: '620 EGP' },
        { id: 'v8', title: 'Size 8', price: null },
      ],
    });
    expect(String(r.matches[0]!.priceHint)).toContain('variant_update');
  });
  it('a long variant list still fits the 4000-character result limit with "Size 7" intact', async () => {
    m.getProductVariants.mockResolvedValue({
      ...VARIANTS,
      variants: Array.from({ length: 45 }, (_, i) => ({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        title: `Size ${i + 1}`,
        price: 60000 + i,
        isActive: true,
      })),
    });
    const r = await find('Plain ring');
    expect(JSON.stringify(r).length).toBeLessThan(4000);
    expect(r.matches[0]).toMatchObject({ variantsShown: 30 });
    expect((r.matches[0]!.variants as unknown[]).length).toBe(30);
  });
  it('several matches ask first and carry no variants (they would be cut by the result limit)', async () => {
    m.list.mockResolvedValue({
      products: [RING_LISTED, { ...RING_LISTED, id: 'ring2', name: 'Plain ring gold' }],
      meta: { total: 2 },
    });
    const r = await find('plain');
    expect(r.needsChoice).toBe(true);
    expect(m.getProductVariants).not.toHaveBeenCalled();
    for (const x of r.matches) expect(x).not.toHaveProperty('variants');
  });
  it('a product without variants carries none and no hint', async () => {
    m.list.mockResolvedValue({
      products: [{ ...RING_LISTED, variantCount: 0 }],
      meta: { total: 1 },
    });
    const r = await find('Plain ring');
    expect(m.getProductVariants).not.toHaveBeenCalled();
    expect(r.matches[0]).not.toHaveProperty('variants');
    expect(r.matches[0]).not.toHaveProperty('priceHint');
  });
  it('a variant read that fails is said, never silently an empty list', async () => {
    m.getProductVariants.mockRejectedValue(new Error('db'));
    const r = await find('Plain ring');
    expect(r.matches[0]).toMatchObject({ variantsUnavailable: true });
    expect(r.matches[0]).not.toHaveProperty('variants');
  });
  it('then variant_update prepares the card for the variant the title named', async () => {
    const r = await find('Plain ring');
    const v7 = (r.matches[0]!.variants as Array<{ id: string; title: string }>).find(
      v => v.title === 'Size 7'
    )!;
    const t = tools.find(x => x.name === 'variant_update')!;
    const d = await t.preview!(
      ctx,
      t.args.parse({ productId: 'ring1', variantId: v7.id, price: '650' }) as never
    );
    expect(d.rows.find(x => x.label.en === 'Variant price (EGP)')).toMatchObject({
      before: '620',
      after: 650,
    });
    expect(d.summary.en).toContain('Size 7');
  });
  it('a product-level price on a product whose variants have their own prices stays refused, with the reason named', async () => {
    const t = tools.find(x => x.name === 'product_update_fields')!;
    await expect(
      t.preview!(ctx, t.args.parse({ productId: 'ring1', price: '650' }) as never)
    ).rejects.toThrow(/PRICE_ON_VARIANTS/);
  });
});
