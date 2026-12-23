/**
 * "Most / least / biggest / almost sold out" questions (test 3 N1 and N10): a list tool returns 10 rows, so the ORDER and the FILTER must be
 * applied to the whole store before the page is cut, and the answer must be told when rows exist that it did not see.
 * Here: the tools hand the sort to the Merchant MCP read, the read hands it to the query, and the shaped result says what is missing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  productList: vi.fn(),
  inventoryList: vi.fn(),
  orderList: vi.fn(),
  customers: vi.fn(),
}));
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: vi.fn(async () => ({
    product: { count: async () => 0 },
    shipment: { findMany: async () => [] },
  })),
  storeSmartLayer: vi.fn(),
  storeRepo: vi.fn(),
}));
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => undefined }));
vi.mock('@api/lib/search/embedding-provider', () => ({ getEmbeddingProvider: () => null }));
vi.mock('@api/lib/store-scoped-read', () => ({
  readInStoreContext: async (_s: string, fn: () => unknown) => fn(),
  runInStoreTenantContext: async (_s: string, fn: () => unknown) => fn(),
}));
vi.mock('@api/services/product.service', () => ({ ProductService: { list: m.productList } }));
vi.mock('@api/services/inventory.service', () => ({
  InventoryService: { listProducts: m.inventoryList },
}));
vi.mock('@api/services/order.service', () => ({ OrderService: { list: m.orderList } }));
vi.mock('@api/services/customer-aggregate.service', async importOriginal => ({
  ...(await importOriginal<object>()),
  aggregateCustomers: m.customers,
  segmentsForCustomers: async () => new Map(),
}));

import { guardAssistantAi } from '@api/smart-layer/ai-guard';
import { callMerchantRead, type ReadToolName } from '@api/smart-layer/merchant-read';
import { loadStoreRegistry, storeRegistry } from '@api/smart-layer/registry';
import { readTools } from '@api/smart-layer/tools/read.tools';

await loadStoreRegistry();
const S = '11111111-1111-4111-8111-111111111111';
const store = { id: S, name: 'n', slug: 's', currency: 'EGP', domain: null };
const who = { storeId: S, userId: 'u', role: 'store_admin' };
const call = (tool: ReadToolName, args: Record<string, unknown>) =>
  callMerchantRead(who, tool, args, { store });

const product = (id: string) => ({
  id,
  name: id,
  price: 100,
  status: 'active',
  trackInventory: true,
  totalInventory: 1,
  images: [],
  categories: [],
});

beforeEach(() => {
  vi.clearAllMocks();
  m.productList.mockResolvedValue({ products: [], pagination: { total: 0 } });
  m.orderList.mockResolvedValue({ orders: [], pagination: { total: 0 } });
});

describe('the sort and the filter reach the query', () => {
  it("the mark for a variant at another price survives the read's row summary", async () => {
    m.productList.mockResolvedValue({
      products: [{ ...product('a'), otherVariantPrices: true }, product('b')],
      pagination: { total: 2 },
    });
    const out = (await call('admin_list_products', { sort: 'price_high', limit: 10 })) as {
      products: Array<{ otherVariantPrices?: boolean }>;
    };
    expect(out.products.map(p => p.otherVariantPrices === true)).toEqual([true, false]);
  });

  it.each([
    ['price_high', 'price_desc'],
    ['price_low', 'price_asc'],
  ])('products %s', async (sort, query) => {
    await call('admin_list_products', { sort, limit: 10 });
    expect(m.productList).toHaveBeenCalledWith(S, expect.objectContaining({ priceSort: query }));
  });

  it.each([
    [{ sort: 'stock_high' }, { sortOrder: 'desc', stockFilter: 'all' }],
    [{ sort: 'stock_low' }, { sortOrder: 'asc', stockFilter: 'all' }],
    [{ stock: 'low' }, { sortOrder: 'asc', stockFilter: 'low_stock' }],
    [{ stock: 'out' }, { sortOrder: 'asc', stockFilter: 'out_of_stock' }],
  ])('products by stock %o: the variant-aware query, tracked products only', async (args, q) => {
    m.inventoryList.mockResolvedValue({
      products: [{ id: 'b' }, { id: 'a' }],
      pagination: { total: 2 },
    });
    // the details come back in another order: the stock order must win
    m.productList.mockResolvedValue({ products: [product('a'), product('b')] });
    const out = (await call('admin_list_products', { ...args, limit: 10 })) as {
      products: Array<{ id: string }>;
    };
    expect(m.inventoryList).toHaveBeenCalledWith(
      S,
      expect.objectContaining({ ...q, sortBy: 'inventory', trackedOnly: true })
    );
    expect(out.products.map(p => p.id)).toEqual(['b', 'a']);
  });

  it('a stock filter with a price sort is refused, never silently dropped', async () => {
    await expect(
      call('admin_list_products', { stock: 'low', sort: 'price_high' })
    ).rejects.toThrow();
    expect(m.inventoryList).not.toHaveBeenCalled();
  });

  it.each([
    ['total_high', 'total_desc'],
    ['total_low', 'total_asc'],
    ['oldest', 'oldest'],
  ])('orders %s', async (sort, query) => {
    await call('admin_list_orders', { sort, limit: 10 });
    expect(m.orderList).toHaveBeenCalledWith(S, expect.objectContaining({ sort: query }));
  });

  it.each([
    ['most_orders', 'often'],
    ['latest_order', 'recent'],
    ['spent_low', 'recent'],
  ])('customers %s sorts EVERY customer before the page is cut', async (sort, first) => {
    const c = (id: string, totalOrders: number, totalSpent: number, last: string) => ({
      id,
      firstName: id,
      lastName: '',
      email: `${id}@example.com`,
      phone: '',
      totalOrders,
      totalSpent,
      lastOrderDate: new Date(last),
      isGuest: false,
    });
    m.customers.mockResolvedValue({
      // highest spend first, as the aggregate returns them: `first` is last here
      customers: [
        c('big', 1, 900, '2026-01-01'),
        c('often', 9, 500, '2026-02-01'),
        c('recent', 2, 100, '2026-03-01'),
      ],
      truncated: false,
      summary: { customers: 3 },
    });
    const out = (await call('admin_list_customers', { sort, limit: 1 })) as {
      customers: Array<{ name: string }>;
    };
    expect(out.customers.map(x => x.name)).toEqual([first]);
  });
});

describe('the list tools', () => {
  const run = async (name: string, args: unknown, result: unknown) => {
    const read = vi.fn(async (..._call: unknown[]) => result);
    const tool = readTools({
      helpSearch: async () => [],
      registry: storeRegistry(),
      assistantCapability: 'ai.merchant-assistant',
      read: read as never,
    }).find(t => t.name === name)!;
    const out = (await tool.read!(
      { ...who, locale: 'en', now: Date.now() } as never,
      tool.args.parse(args) as never
    )) as Record<string, unknown>;
    return { out, sent: read.mock.calls[0]![2] };
  };

  // live round 9: asked beside another question, "11 products in total" was said, the active count of a shop with 15
  it('says what the product count counts when the per-status counts are beside it', async () => {
    const { out } = await run(
      'list_products',
      {},
      {
        products: [],
        pagination: { total: 15 },
        countsByStatus: { active: 11, draft: 3, archived: 1 },
      }
    );
    expect(out.productCount).toBe(15);
    expect(String(out.productCountIs)).toContain('countsByStatus.active');
  });

  it.each([
    ['list_products', { sort: 'price_high' }, 'products', 'admin_list_products'],
    ['list_products', { stock: 'low' }, 'products', 'admin_list_products'],
    ['list_orders', { sort: 'total_high' }, 'orders', 'admin_list_orders'],
    ['list_customers', { sort: 'most_orders' }, 'customers', 'admin_list_customers'],
  ])('%s passes %o on and says how many rows it did not see', async (name, args, key) => {
    const { out, sent } = await run(name, args, {
      [key]: Array.from({ length: 10 }, (_, i) => ({ id: String(i) })),
      pagination: { total: 12 },
    });
    expect(sent).toMatchObject(args);
    expect(out.notShown).toBe(2);
    expect(String(out.pageNote)).toContain('say there are more');
  });

  // the order by price is the product's own price: the MERCHANT is told in the reply itself, not left to the model
  it.each([
    ['en', 'Prices are compared by the product price, not variant prices.'],
    ['ar', 'المقارنة بسعر المنتج نفسه، مش بأسعار المقاسات والألوان.'],
  ] as const)(
    '%s: an answer read off a price order says which price it compared',
    async (l, line) => {
      const answer = async (args: unknown, otherVariantPrices = true, said = '') => {
        const { out } = await run('list_products', args, {
          products: [{ id: '1', name: 'Ring', otherVariantPrices }],
          pagination: { total: 1 },
        });
        const ai = {
          run: async () => ({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: `${l === 'en' ? 'The ring.' : 'الخاتم.'}${said}`,
                },
              },
            ],
          }),
        };
        const reply = (await guardAssistantAi(ai, undefined, undefined, l).run('m', {
          messages: [
            { role: 'user', content: 'q' },
            { role: 'tool', name: 'list_products', content: JSON.stringify(out) },
          ],
        })) as { choices: Array<{ message: { content: string } }> };
        return reply.choices[0]!.message.content;
      };
      expect(await answer({ sort: 'price_high' })).toContain(line);
      expect(await answer({ sort: 'stock_low' })).not.toContain(line);
      // no listed product has a size or colour at another price: the sentence would tell the merchant nothing
      expect(await answer({ sort: 'price_high' }, false)).not.toContain(line);
      // a rewritten answer that already carries the sentence gets it once
      const twice = await answer({ sort: 'price_high' }, true, `\n\n${line}`);
      expect(twice.split(line)).toHaveLength(2);
    }
  );

  it('a list that fits says nothing about missing rows', async () => {
    const { out } = await run(
      'list_products',
      {},
      { products: [{ id: '1' }], pagination: { total: 1 } }
    );
    expect(out).not.toHaveProperty('notShown');
  });
});
