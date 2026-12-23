/**
 * The new questions of live test 3 (audit part B, N1-N4, N6, N9, N10, N12): what code can prove is that the tool which holds the true figure is
 * OFFERED to the model for that wording, against the live registry and the real tools. What the model then writes is proven only by a live run.
 * N1 and N10 need the list sorted and filtered before the page is cut: assistant-list-order.test.ts.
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

import { loadStoreRegistry, storeRegistry } from '@api/smart-layer/registry';
import { changeTools } from '@api/smart-layer/tools/change-tools';
import { readTools } from '@api/smart-layer/tools/read.tools';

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

describe('test 3 new questions: the tool with the figure is offered', () => {
  it.each([
    ['N1', 'Which products are almost sold out?', ['list_products']],
    ['N2', 'average order value this week', ['get_analytics']],
    ['N3', 'compare sales this week with the week before', ['get_analytics']],
    ['N4', 'ازاي أضيف موظف جديد؟', ['help_search']],
    ['N6', 'عايز أوقف بيع منتج فترة من غير ما أمسحه', ['product_set_status']],
    ['N9', 'عندي كام عميل وكام طلب معلق؟', ['list_customers', 'list_orders']],
    ['N10', 'eh aghla montag we se3ro kam?', ['list_products']],
    ['N12', 'how many orders are shipped?', ['list_orders']],
  ])('%s "%s"', (_row, question, wanted) => {
    expect(offered(question)).toEqual(expect.arrayContaining(wanted));
  });
});
