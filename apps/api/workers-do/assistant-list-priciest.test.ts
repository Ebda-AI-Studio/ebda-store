// @runtime: workers
/**
 * The assistant's product list holds 10 rows. In a shop with 17 products whose most expensive one is the oldest, the newest-first page
 * leaves it out: the answer must say there are more, and asking by price must put it first. Real tool, services, StoreDO and D1.
 */
import { beforeAll, expect, it } from 'vitest';
import { runWithRequestDb } from '@ebda/database';
import type { TurnCtx } from '@ebda/shared/smart-layer';
import { storeAdapter } from '../src/smart-layer/adapter';
import { loadStoreRegistry } from '../src/smart-layer/registry';
import { idOf, seedWorld, T0 } from './assistant-world';
import { FIXED, idTarget, outsideRecords } from './assistant-card-cases';

const STORE = '33333333-3333-4333-8333-333333333333';
const priciest = idOf('products', 1);
const ctx = {
  product: 'store',
  storeId: STORE,
  userId: idTarget.owner,
  role: 'store_admin',
  locale: 'ar',
  now: Date.now(),
  conversationId: 'c1',
  authTime: Math.floor(Date.now() / 1000),
  releaseId: 'r1',
} as TurnCtx;

type Listed = {
  productCount: number;
  shown: number;
  notShown?: number;
  pageNote?: string;
  products: Array<{ id: string }>;
};

await loadStoreRegistry(() => import('../src/cf/modules/assistant-registry.mjs'));
const tool = storeAdapter({ storeId: STORE, ai: { run: async () => ({}) } })
  .tools()
  .find(t => t.name === 'list_products')!;

/** The arguments go through the tool's own schema, as a model's do. */
const list = (args: Record<string, unknown>) =>
  runWithRequestDb(
    () => outsideRecords(STORE) as never,
    () => tool.read!(ctx, tool.args.parse(args) as never)
  ) as Promise<Listed>;

beforeAll(async () => {
  await seedWorld(STORE, {
    ...FIXED,
    products: {
      ...FIXED.products,
      price: (i: number) => (i === 1 ? 9000 : 100 + i),
      created_at: (i: number) => T0 + i * 1000,
    },
  });
}, 120_000);

it('a page without the most expensive product says there are more', async () => {
  const out = await list({});
  expect(out).toMatchObject({ productCount: 17, shown: 10, notShown: 7 });
  expect(out.pageNote).toContain('say there are more');
  // the scenario itself: without a sort the model never sees it
  expect(out.products.map(p => p.id)).not.toContain(priciest);
});

it('asked by price, the most expensive product of the whole store is first', async () => {
  const out = await list({ sort: 'price_high' });
  expect(out.products[0]!.id).toBe(priciest);
  expect(out.notShown).toBe(7);
});
