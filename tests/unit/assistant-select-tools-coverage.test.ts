/**
 * Register rows 3755 + 3757: nothing in CI checked that a REAL merchant request still gets its tool through `selectTools` (the golden tasks
 * bypass selection and the real-model eval is off in CI). This runs requests against the REAL Store registry and tools (no snapshot to drift:
 * the registry is rebuilt from the live code on every run), in act mode, the way a merchant's first message arrives.
 *
 *  1. CASES: a table of real requests -> the tool that must be offered.
 *  2. EXAMPLES: every live capability that has a tool must get that tool offered for each example sentence its OWN registry entry lists.
 * A gap that is known (a selection fix in the foundation, vendored later) goes in KNOWN_GAPS with its reference; the test fails when a
 * listed gap starts passing, so the list can only shrink. The vendored select-tools.ts is NOT edited here.
 */
import { describe, expect, it, vi } from 'vitest';
import { selectTools } from '@ebda/shared/smart-layer';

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
const offered = (q: string) =>
  selectTools(q, tools, registry, { mode: 'act', untrustedInContext: false }).map(t => t.name);

/** `request` -> `tool`: gaps that exist today. Each needs a reference; an entry that now passes fails the test (remove it). */
const KNOWN_GAPS = new Map<string, string>([
  // e.g. ['Cancel order 1042', 'fdn#401 (a noun beats a verb)'],
]);

const CASES: Array<[string, string]> = [
  ['Cancel order 1042', 'order_cancel'],
  ['الغي الاوردر 1042', 'order_cancel'],
  ['Mark order 1042 as shipped', 'order_set_status'],
  ['Refund order 1042', 'order_refund'],
  ['How many orders today?', 'list_orders'],
  ['How many orders today?', 'get_analytics'],
  ['عايز اعرف مبيعات الاسبوع', 'get_analytics'],
  ['What are my best selling products?', 'get_analytics'],
  ['Which products are low on stock?', 'inventory_adjust'],
  ['Set the stock of Blue Tee to 20', 'inventory_adjust'],
  ['خلي مخزون التيشيرت ٢٠', 'inventory_adjust'],
  ['Change the price of Blue Tee to 250', 'product_update_fields'],
  ['غير سعر التيشيرت الازرق ل ٢٥٠', 'product_update_fields'],
  ['Hide the product Blue Tee', 'product_set_status'],
  ['Add a new product called Cap', 'product_create'],
  ['Create a coupon SAVE10 for 10%', 'coupon_create'],
  ['اعمل كوبون خصم ١٠٪', 'coupon_create'],
  ['سعر الشحن كام؟', 'delivery_rates'],
  ['How much is shipping to Cairo?', 'delivery_rates'],
  ['How do I change my shipping price?', 'shipping_rate_set'],
];

describe('real merchant requests still get their tool (row 3755)', () => {
  it.each(CASES)('%s -> %s', (q, tool) => {
    if (KNOWN_GAPS.has(q)) {
      expect(offered(q), `known gap ${KNOWN_GAPS.get(q)} now passes: remove it`).not.toContain(
        tool
      );
    } else {
      expect(offered(q)).toContain(tool);
    }
  });
});

describe('every live capability with a tool is reachable from its own examples (row 3757)', () => {
  const pairs = tools.flatMap(t => {
    const cap = registry.caps.get(t.capabilityId);
    if (!cap || cap.status !== 'live' || cap.policy === 'forbidden') return [];
    return cap.examples.map(example => [t.name, example] as const);
  });

  it('there are examples to check (a registry with none would pass this suite for nothing)', () => {
    expect(pairs.length).toBeGreaterThan(10);
  });

  it('each tool is offered for at least one example of its own capability', () => {
    const byTool = new Map<string, string[]>();
    for (const [name, example] of pairs) byTool.set(name, [...(byTool.get(name) ?? []), example]);
    const unreachable = [...byTool]
      .filter(([name, examples]) => !examples.some(e => offered(e).includes(name)))
      .map(([name]) => name)
      .filter(name => !KNOWN_GAPS.has(`tool:${name}`));
    expect(unreachable).toEqual([]);
  });
});
