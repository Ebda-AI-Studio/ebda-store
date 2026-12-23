/**
 * Tool-selection drift guard (register row "select-tools coverage snapshot drift guard").
 * ebda-foundation tests 25 real merchant requests against a hand-kept SNAPSHOT of this registry (select-tools.coverage.test.ts), whose
 * descriptions are cut at about 330 characters. This test runs the same requests through the same selectTools against the LIVE registry
 * and the real tools with their full descriptions, so a new tool that crowds a request out of the 15-tool cap, a rewritten description or a
 * retitled capability fails here, in the Store's own CI, instead of in front of a merchant.
 * The 25 requests are ONE table, vendored from ebda-foundation (select-tools.requests.ts), so both tests run the same rows.
 */
import { describe, expect, it, vi } from 'vitest';
import { MAX_TOOLS, selectTools } from '@ebda/shared/smart-layer';
import { SELECT_TOOLS_REQUESTS as REQUESTS } from '../../packages/shared/src/foundation/smart-layer/plan/select-tools.requests';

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

  // a PRICE request with a verb the stock phrases also use (raise, زوّد) goes to the price tool: it is offered, and ranked above the stock
  // tool. The stock tool may still be offered further down (selection is word overlap, and «زوّد المخزون» must keep reaching it).
  it.each([
    'make the price 500',
    'raise the price to 500',
    'increase the price of the gold ring',
    'خلّي السعر 500',
    'زوّد سعر المنتج',
  ])('"%s" ranks the price tool above inventory_adjust', question => {
    const out = offered(question);
    expect(out).toContain('product_update_fields');
    const stock = out.indexOf('inventory_adjust');
    if (stock >= 0) expect(out.indexOf('product_update_fields')).toBeLessThan(stock);
  });

  it.each(REQUESTS)('%s -> %s', (question, expected) => {
    const out = offered(question);
    expect(out.length).toBeLessThanOrEqual(MAX_TOOLS);
    expect(out).toContain(expected);
  });
});
