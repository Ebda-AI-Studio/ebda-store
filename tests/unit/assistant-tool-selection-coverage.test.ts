/**
 * Tool-selection drift guard (register row "select-tools coverage snapshot drift guard").
 * ebda-foundation tests 25 real merchant requests against a hand-kept SNAPSHOT of this registry (select-tools.coverage.test.ts), whose
 * descriptions are cut at about 330 characters. This test runs the same requests through the same selectTools against the LIVE registry
 * and the real tools with their full descriptions, so a new tool that crowds a request out of the 15-tool cap, a rewritten description or a
 * retitled capability fails here, in the Store's own CI, instead of in front of a merchant.
 * Keep REQUESTS equal to the table in ebda-foundation `packages/foundation/src/smart-layer/plan/select-tools.coverage.test.ts`.
 */
import { describe, expect, it, vi } from 'vitest';
import { MAX_TOOLS, selectTools } from '@ebda/shared/smart-layer';

vi.mock('@api/lib/repo-factory', () => ({
  storeDb: vi.fn(),
  storeSmartLayer: vi.fn(),
  storeRepo: vi.fn(),
}));
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => undefined }));
vi.mock('@api/lib/search/embedding-provider', () => ({ getEmbeddingProvider: () => null }));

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

const offered = (q: string): string[] =>
  selectTools(q, tools, registry, { mode: 'act', untrustedInContext: false }).map(t => t.name);

// [what the merchant types, the tool that does the job]
const REQUESTS: Array<[string, string]> = [
  ['cancel order 1042', 'order_cancel'],
  ['الغي الاوردر ده', 'order_cancel'],
  ['العميل عايز يلغي الطلب', 'order_cancel'],
  ['raise stock by 1 for 21k gold ring', 'inventory_adjust'],
  ['زوّد مخزون خاتم دهب 21 بواحد', 'inventory_adjust'],
  ['set the stock of 21k gold ring — QA test to 11', 'inventory_adjust'],
  ['add 1 to the stock of the 21k gold ring', 'inventory_adjust'],
  ['how many left? change the stock of silver bracelet to 8', 'inventory_adjust'],
  ['refund this order to the customer', 'order_refund'],
  ['رجّع فلوس الاوردر ده للعميل', 'order_refund'],
  ['change the price of the 21k gold ring to 4500', 'product_update_fields'],
  ['غير سعر المنتج ده', 'product_update_fields'],
  ['add a new product', 'product_create'],
  ['عايز اضيف منتج بسعر 250 جنيه', 'product_create'],
  ['set free shipping over 1000 EGP', 'shipping_rate_set'],
  ['غيّر سعر الشحن للقاهرة', 'shipping_rate_set'],
  ['create a 10% coupon', 'coupon_create'],
  ['اعمل كوبون خصم 10%', 'coupon_create'],
  ['mark the order as shipped', 'order_set_status'],
  ['اشحن الاوردر', 'order_set_status'],
  ['hide this product from the store', 'product_set_status'],
  ['اخفي المنتج ده', 'product_set_status'],
  ['what are my delivery rates', 'delivery_rates'],
  ['show my recent orders', 'list_orders'],
  ['approve the return', 'return_approve'],
  ['اقبل المرتجع', 'return_approve'],
];

describe('selectTools against the live Store registry: a real merchant request keeps the tool that does the job inside the cap', () => {
  it('the table names only tools the Store really has', () => {
    const names = new Set(tools.map(t => t.name));
    expect(REQUESTS.map(([, t]) => t).filter(t => !names.has(t))).toEqual([]);
  });

  // a question that merely CONTAINS "set" as the start of a longer word ("settings", "setup") must not pull the stock tool in
  it.each([
    'payment settings',
    'set up my store',
    'how do I change my notification settings',
    'إعدادات الدفع',
  ])('"%s" does not offer inventory_adjust', question => {
    expect(offered(question)).not.toContain('inventory_adjust');
  });

  // the stock phrases name the stock, so a PRICE request with the same verb goes to the price tool, never to the stock tool
  it.each([
    'make the price 500',
    'raise the price to 500',
    'increase the price of the gold ring',
    'خلّي السعر 500',
    'زوّد سعر المنتج',
  ])('"%s" picks the price tool, not inventory_adjust', question => {
    const out = offered(question);
    expect(out).toContain('product_update_fields');
    expect(out).not.toContain('inventory_adjust');
  });

  it.each(REQUESTS)('%s -> %s', (question, expected) => {
    const out = offered(question);
    expect(out.length).toBeLessThanOrEqual(MAX_TOOLS);
    expect(out).toContain(expected);
  });
});
