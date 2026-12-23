/**
 * Live QA 2026-12-07 (Amelia): the assistant said 4,192,000 EGP where the admin showed 39,640, and 19 orders "today" where the admin's Today
 * showed 10. Two roots, both in how a tool talks to the model:
 *  1. Money. Amounts are integer piastres; the read tools handed them over raw, so the model read them as pounds (about 100 times too high). Now
 *     no tool gives the model a raw amount: it gets "39,640 EGP" (store currency), in ONE helper (smart-layer/money.ts).
 *  2. Periods. The model has no clock or zone; it sent no dates and the tool's default window (this month so far) came back as "today". Now a
 *     named `period` is resolved on the server in the store's Cairo day with the admin picker's boundaries, and the answer names its window.
 * Each test below is red without its fix (the mutation proofs at the end show the guards can fail).
 */
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  analytics: vi.fn(),
  top: vi.fn(),
  orders: vi.fn(),
  products: vi.fn(),
  low: vi.fn(async (): Promise<unknown[]> => []),
}));
const store = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'n',
  slug: 's',
  currency: 'EGP',
  domain: null,
};
vi.mock('@api/lib/repo-factory', () => ({
  storeDb: vi.fn(async () => ({
    store: { findUnique: async () => store },
    product: { count: async () => 1 },
    shipment: { findMany: async () => [], findFirst: async () => null },
    orderEvent: { findMany: async () => [] },
  })),
  storeSmartLayer: vi.fn(),
}));
vi.mock('@api/services/plan.service', () => ({
  planService: { listPlans: vi.fn(async () => []) },
}));
vi.mock('@api/services/setup-guide.service', () => ({
  SetupGuideService: { get: vi.fn(async () => ({})) },
}));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: vi.fn(async () => true) }));
vi.mock('@api/services/ai.service', () => ({ recordUsage: vi.fn(async () => undefined) }));
vi.mock('@api/lib/ai-quota', () => ({ assertAiQuota: vi.fn(async () => undefined) }));
vi.mock('@api/lib/store-ai-switch', () => ({ isStoreAiEnabled: vi.fn(async () => true) }));
vi.mock('@api/lib/search/embedding-provider', () => ({ getEmbeddingProvider: () => null }));
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => undefined }));
vi.mock('@api/services/analytics.service', () => ({
  AnalyticsService: {
    getDashboardStats: (...a: unknown[]) => h.analytics(...a),
    getTopProducts: (...a: unknown[]) => h.top(...a),
    getLowStockProducts: () => h.low(),
  },
}));
vi.mock('@api/services/order.service', () => ({
  OrderService: {
    list: (...a: unknown[]) => h.orders(...a),
    getById: async () => ({
      id: 'o1',
      orderNumber: 'ORD-1',
      status: 'confirmed',
      paymentStatus: 'pending',
      subtotal: 100000,
      shipping: 5000,
      discount: 2000,
      tax: 0,
      total: 103000,
      items: [
        { id: 'i1', productId: 'p1', productName: 'x', quantity: 2, price: 50000, total: 100000 },
      ],
      payments: [{ id: 'pay1', provider: 'cod', method: 'cod', status: 'pending', amount: 103000 }],
      createdAt: new Date(),
    }),
  },
}));
vi.mock('@api/services/product.service', () => ({
  ProductService: {
    list: (...a: unknown[]) => h.products(...a),
    getById: async () => ({
      id: 'p1',
      name: 'Echo',
      slug: 'echo',
      status: 'active',
      price: 192000,
      compareAtPrice: 250000,
      costPrice: 90000,
      inventory: 3,
      trackInventory: true,
      featured: false,
      categories: [],
      variants: [{ id: 'v1', title: 'S', price: 192000, inventory: 3 }],
      images: [],
    }),
  },
}));
vi.mock('@api/lib/store-scoped-read', () => ({
  readInStoreContext: async (_s: string, fn: () => Promise<unknown>) => fn(),
  runInStoreTenantContext: async (_s: string, fn: () => Promise<unknown>) => fn(),
}));

import type { TurnCtx } from '@ebda/shared/smart-layer';
import { summarizeFunnel } from '@api/services/accounting/funnel-report.service';
import { storeAdapter } from '@api/smart-layer/adapter';
import { loadStoreRegistry } from '@api/smart-layer/registry';
import { findRawMoney, formatMoneyFields, moneyText } from '@api/smart-layer/money';
import { survivesEngineCut } from '@api/smart-layer/read-shape';
import { cairoBound, periodRange, windowArgs } from '@api/smart-layer/periods';

await loadStoreRegistry();

// 2026-12-07 13:00 in Cairo (UTC+2 in winter)
const NOW = Date.UTC(2026, 11, 7, 11, 0, 0);
const ctx = (over: Partial<TurnCtx> = {}): TurnCtx => ({
  product: 'store',
  storeId: store.id,
  userId: 'u1',
  role: 'store_admin',
  locale: 'ar',
  now: NOW,
  conversationId: 'c1',
  releaseId: 'r',
  ...over,
});
const tool = (n: string) =>
  storeAdapter({ storeId: store.id, ai: { run: async () => ({}) } })
    .tools()
    .find(t => t.name === n)!;
const run = (n: string, a: Record<string, unknown> = {}, c: Partial<TurnCtx> = {}) =>
  tool(n).read!(ctx(c), a);

describe('moneyText: the one formatter', () => {
  it('writes piasters as pounds with the store currency', () => {
    expect(moneyText(3964000, 'EGP')).toBe('39,640 EGP');
    expect(moneyText(1234567, 'EGP')).toBe('12,345.67 EGP');
    expect(moneyText(50, 'EGP')).toBe('0.50 EGP');
    expect(moneyText(0)).toBe('0 EGP');
    expect(moneyText(-250000, 'EGP')).toBe('-2,500 EGP');
    expect(moneyText(null)).toBeNull();
  });
});

describe('MCP-backed reads never give the model a raw amount', () => {
  it('get_analytics: the live case (3,964,000 piasters is 39,640 EGP, not millions)', async () => {
    h.analytics.mockResolvedValue({
      totalRevenue: 3964000,
      totalOrders: 10,
      totalCustomers: 8,
      allTimeCustomers: 40,
      totalProducts: 12,
      averageOrderValue: 396400,
      conversionRate: null,
      revenueChange: 12.5,
      ordersChange: 0,
      customersChange: 0,
      previousRevenue: 100000,
      previousOrders: 1,
      previousCustomers: 1,
      previousProfit: null,
      totalProfit: null,
      profitItemsMissingCost: 0,
      profitRevenueMissingCost: 0,
      profitChange: null,
    });
    h.top.mockResolvedValue([
      { id: 'p1', name: 'Echo Earrings', slug: 'echo', revenue: 192000, quantity: 1 },
    ]);
    const out = (await run('get_analytics', { period: 'today' })) as {
      stats: Record<string, unknown>;
      comparedWith: Record<string, unknown>;
      topProducts: Array<Record<string, unknown>>;
      window: { period: string };
    };
    expect(out.stats.totalRevenue).toBe('39,640 EGP');
    expect(out.stats.averageOrderValue).toBe('3,964 EGP');
    expect(out.comparedWith.revenue).toBe('1,000 EGP'); // the previous window, named (read-shape.ts), converted like every amount
    expect(out.stats.previousRevenue).toBeUndefined(); // never an unnamed "previous"
    expect(out.stats.totalOrders).toBe(10); // a count stays a count
    expect(out.comparedWith.salesChangePercent).toBe(12.5); // a percent stays a percent
    expect(out.topProducts[0]!.revenue).toBe('1,920 EGP');
    expect(findRawMoney(out)).toEqual([]);
    // These amounts are already text: the "minor units" statement for outside assistants must not reach this model.
    expect(JSON.stringify(out)).not.toMatch(/amount_units|_text"/);
  });

  it('list_orders, get_order, list_products, get_product', async () => {
    h.orders.mockResolvedValue({
      orders: [
        {
          id: 'o1',
          orderNumber: 'ORD-1',
          status: 'confirmed',
          paymentStatus: 'paid',
          total: 396400,
          shipping: 5000,
          items: [{}],
          createdAt: new Date(),
          customer: null,
        },
      ],
      pagination: { page: 1, limit: 10, total: 10, totalPages: 1 },
    });
    h.products.mockResolvedValue({
      products: [
        {
          id: 'p1',
          name: 'Echo',
          slug: 'echo',
          status: 'active',
          price: 192000,
          compareAtPrice: 250000,
          inventory: 3,
          trackInventory: true,
          featured: false,
          categories: [],
        },
      ],
      pagination: { total: 1 },
    });
    const orders = (await run('list_orders', { period: 'today' })) as {
      orders: Array<Record<string, unknown>>;
      orderCount: number;
    };
    expect(orders.orders[0]!.total).toBe('3,964 EGP');
    expect(orders.orderCount).toBe(10); // the count is NOT money
    expect(findRawMoney(orders)).toEqual([]);

    const order = (await run('get_order', {
      order: '0b8a6f0e-4c1d-4e0e-9c3a-5d6f7a8b9c0d',
    })) as Record<string, unknown>;
    expect(order).toMatchObject({
      subtotal: '1,000 EGP',
      shipping: '50 EGP',
      discount: '20 EGP',
      total: '1,030 EGP',
    });
    expect((order.items as Array<Record<string, unknown>>)[0]).toMatchObject({
      price: '500 EGP',
      total: '1,000 EGP',
      quantity: 2,
    });
    expect((order.payments as Array<Record<string, unknown>>)[0]!.amount).toBe('1,030 EGP');
    expect(findRawMoney(order)).toEqual([]);

    const products = (await run('list_products')) as { products: Array<Record<string, unknown>> };
    expect(products.products[0]).toMatchObject({ price: '1,920 EGP', stock: 3 });
    const product = (await run('get_product', { productId: 'p1' }, {})) as Record<string, unknown>;
    expect(product).toMatchObject({ price: '1,920 EGP', costPrice: '900 EGP' });
    expect((product.variants as Array<Record<string, unknown>>)[0]!.price).toBe('1,920 EGP');
    expect(findRawMoney(product)).toEqual([]);
  });

  it('customers and the funnel (real summarizeFunnel shape) are converted too', () => {
    const customers = formatMoneyFields(
      {
        customers: [
          {
            customerRef: 'c',
            orderCount: 3,
            totalSpent: 123450,
            avgOrderValue: 41150,
            currency: 'EGP',
          },
        ],
        pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
        summary: {
          customers: 1,
          buyers: 1,
          orders: 3,
          totalSpent: 123450,
          avgOrderValue: 41150,
          repeatRate: 0.5,
        },
      },
      'EGP'
    );
    expect(customers.customers[0]).toMatchObject({ totalSpent: '1,234.50 EGP', orderCount: 3 });
    expect(customers.summary).toMatchObject({
      totalSpent: '1,234.50 EGP',
      orders: 3,
      repeatRate: 0.5,
    });
    expect(findRawMoney(customers)).toEqual([]);
    const funnel = formatMoneyFields(
      summarizeFunnel(
        [
          {
            periodDate: new Date('2026-12-06'),
            productViews: 10,
            cartsCreated: 2,
            cartItemsAdded: 3,
            ordersCompleted: 1,
            revenueFils: 250000,
          },
        ] as never,
        7
      ),
      'EGP'
    );
    expect(funnel.revenueFils).toBe('2,500 EGP');
    expect(funnel.days[0]!.revenueFils).toBe('2,500 EGP');
    expect(findRawMoney(funnel)).toEqual([]);
  });

  it('GUARD: a raw amount under a money key is found (so the guard can fail), and an unformatted tool result trips it', () => {
    expect(findRawMoney({ stats: { totalRevenue: 3964000, totalOrders: 10 } })).toEqual([
      '$.stats.totalRevenue',
    ]);
    expect(findRawMoney({ orders: [{ total: 1 }], pagination: { total: 5 } })).toEqual([
      '$.orders[0].total',
    ]);
    expect(findRawMoney({ price: '10 EGP', priceEgp: '10', count: 3 })).toEqual([]);
  });
});

describe('periods: the model never works out a date', () => {
  it('today is the Cairo day, with the admin picker boundaries', () => {
    const r = periodRange('today', new Date(NOW));
    expect(r.from.toISOString()).toBe('2026-12-06T22:00:00.000Z');
    expect(r.to.toISOString()).toBe('2026-12-07T21:59:59.999Z');
  });
  it('yesterday, last_7, last_30, this_month, last_month, this_year', () => {
    const iso = (p: Parameters<typeof periodRange>[0]) => {
      const r = periodRange(p, new Date(NOW));
      return [r.from.toISOString(), r.to.toISOString()];
    };
    expect(iso('yesterday')).toEqual(['2026-12-05T22:00:00.000Z', '2026-12-06T21:59:59.999Z']);
    expect(iso('last_7')).toEqual(['2026-11-30T22:00:00.000Z', '2026-12-07T21:59:59.999Z']);
    expect(iso('last_30')[0]).toBe('2026-11-07T22:00:00.000Z');
    expect(iso('this_month')).toEqual(['2026-11-30T22:00:00.000Z', '2026-12-07T21:59:59.999Z']);
    expect(iso('last_month')).toEqual(['2026-10-31T22:00:00.000Z', '2026-11-30T21:59:59.999Z']);
    expect(iso('this_year')[0]).toBe('2025-12-31T22:00:00.000Z');
  });
  it('just after Cairo midnight is already the next day (UTC would still be yesterday)', () => {
    const r = periodRange('today', new Date(Date.UTC(2026, 11, 7, 22, 30)));
    expect(r.from.toISOString()).toBe('2026-12-07T22:00:00.000Z');
  });
  it('summer time: Cairo is UTC+3', () => {
    const r = periodRange('today', new Date(Date.UTC(2026, 6, 10, 12, 0)));
    expect(r.from.toISOString()).toBe('2026-07-09T21:00:00.000Z');
  });
  it('a bare model date is a Cairo day, not UTC midnight; a same-day from/to is the whole day', () => {
    expect(cairoBound('2026-12-07', 'from')).toBe('2026-12-06T22:00:00.000Z');
    expect(cairoBound('2026-12-07', 'to')).toBe('2026-12-07T21:59:59.999Z');
    expect(cairoBound('2026-12-07T10:00:00Z', 'from')).toBe('2026-12-07T10:00:00Z');
  });
  it('no period and no dates names the default window honestly', () => {
    expect(windowArgs({}, new Date(NOW))).toMatchObject({
      args: {},
      window: { period: 'this_month_so_far' },
    });
  });

  it('get_analytics(period: today) asks the SAME analytics service the admin uses, for the Cairo day, and names the window', async () => {
    h.analytics.mockClear();
    h.analytics.mockResolvedValue({ totalRevenue: 3964000, totalOrders: 10 });
    h.top.mockResolvedValue([]);
    const out = (await run('get_analytics', { period: 'today' })) as {
      window: { period: string; from: string; to: string };
      stats: { totalOrders: number };
    };
    const range = h.analytics.mock.calls[0]![1] as { startDate: Date; endDate: Date };
    expect(range.startDate.toISOString()).toBe('2026-12-06T22:00:00.000Z');
    expect(range.endDate.toISOString()).toBe('2026-12-07T21:59:59.999Z');
    expect(out.window).toMatchObject({ period: 'today', from: '2026-12-07', to: '2026-12-07' }); // the Cairo day, not the UTC instants
    expect(out.stats.totalOrders).toBe(10);
  });
  it('list_orders(period: yesterday) filters the order list to the Cairo day', async () => {
    h.orders.mockClear();
    h.orders.mockResolvedValue({
      orders: [],
      pagination: { page: 1, limit: 10, total: 0, totalPages: 1 },
    });
    await run('list_orders', { period: 'yesterday' });
    const o = h.orders.mock.calls[0]![1] as { from: Date; to: Date };
    expect(o.from.toISOString()).toBe('2026-12-05T22:00:00.000Z');
    expect(o.to.toISOString()).toBe('2026-12-06T21:59:59.999Z');
  });
  it('an unknown period is refused by the tool schema, never guessed', () => {
    expect(tool('get_analytics').args.safeParse({ period: 'last_century' }).success).toBe(false);
    expect(tool('get_analytics').args.safeParse({ period: 'today' }).success).toBe(true);
  });
});

describe('every free tool is accounted for (a new one must say how it treats money)', () => {
  // Money tools: MCP reads are converted in merchant-read.ts and billing_invoices by formatMoneyFields (tests above); every other one writes its
  // amounts as `*Egp` strings itself and is asserted in its own assistant-tools-*.test.ts (finance, payments, billing, messaging, shipping).
  const MONEY = [
    'list_products',
    'find_product', // price in words (tests/unit/assistant-find-product.test.ts)
    'get_product',
    'list_orders',
    'get_order',
    'list_customers',
    'get_customer',
    'get_analytics',
    'get_funnel',
    'billing_invoices',
    'billing_overview',
    'quote_plan',
    'delivery_rates',
    'finance_overview',
    'finance_profit_and_loss',
    'finance_balance_sheet',
    'finance_vat_report',
    'bank_unmatched_list',
    'invoices_list',
    'invoice_get',
    'payment_abandonments_list',
    'payment_events_for_order',
    'affiliates_overview',
    'wallet_overview',
  ];
  // Reads that return no amount at all (help, screens, switches, counts, names).
  const NO_MONEY = [
    'help_search',
    'show_me_where',
    'get_store_setup',
    'get_order_details',
    'guide_chat_help',
    'guide_shopper_mcp',
    'guide_contact_enquiries',
    'guide_wallet_credit',
    'pages_list',
    'shopper_features_status',
    'customer_account_status',
    'profit_anomalies_list',
    'campaigns_overview',
    'newsletter_subscribers_summary',
    'push_recent_broadcasts',
    'whatsapp_link_status',
    'lifecycle_emails_overview',
    'loyalty_overview',
    'my_features',
    'list_my_stores',
    'merchant_mcp_status',
  ];
  it('every free tool is classified: a new read tool fails here until it is listed as money (and proven) or as amount-free', () => {
    const free = storeAdapter({ storeId: store.id, ai: { run: async () => ({}) } })
      .tools()
      .filter(t => t.policy === 'free')
      .map(t => t.name);
    expect(free.filter(n => !MONEY.includes(n) && !NO_MONEY.includes(n))).toEqual([]);
    expect([...MONEY, ...NO_MONEY].filter(n => !free.includes(n))).toEqual([]);
  });
});

/**
 * Row 3304: asked two things at once, the assistant said "11 products in total" for a shop with 15, 11 of them on sale. The dashboard
 * read it uses for orders carries `totalProducts`, which counts ACTIVE products only, and its customer counts are not the Customers
 * page's either. A count the model reads says what it counts.
 */
describe('a count the dashboard read hands the model says what it counts', () => {
  // made-up shop: 15 products (11 on sale); 2 customers ordered today, 9 ever ordered; 23 products low on stock
  const read = async () => {
    h.analytics.mockResolvedValue({
      totalRevenue: 0,
      totalOrders: 3,
      totalCustomers: 2,
      allTimeCustomers: 9,
      totalProducts: 11,
    });
    h.top.mockResolvedValue(
      Array.from({ length: 10 }, (_, i) => ({
        id: `11111111-1111-4111-8111-0000000000${10 + i}`,
        name: `A best seller with a long enough name ${i}`,
        slug: `a-best-seller-with-a-long-enough-name-${i}`,
        revenue: 1000,
        quantity: 2,
      }))
    );
    h.low.mockResolvedValueOnce(
      Array.from({ length: 20 }, (_, i) => ({
        id: `low-${i}`,
        name: `A product with a long enough name ${i}`,
        slug: `a-product-with-a-long-enough-name-${i}`,
        inventory: 1,
        images: [{ url: `https://cdn.example/a-fairly-long-image-path/low-${i}.webp` }],
        totalMatches: 23,
      }))
    );
    return (await run('get_analytics', { period: 'today' })) as {
      stats: Record<string, unknown>;
      countNote: string;
      lowStockProducts: unknown;
    };
  };

  it('the 11 is the products on sale, never a total', async () => {
    const out = await read();
    expect(out.stats.activeProducts).toBe(11);
    expect(out.stats.totalProducts).toBeUndefined();
    expect(out.countNote).toContain('list_products');
  });

  it('customers of the window and customers ever are not called the total', async () => {
    const out = await read();
    expect(out.stats.customersWhoOrdered).toBe(2);
    expect(out.stats.customersWhoEverOrdered).toBe(9);
    expect(out.stats.totalCustomers).toBeUndefined();
    expect(out.stats.allTimeCustomers).toBeUndefined();
    expect(out.countNote).toContain('list_customers');
    expect(out.stats.totalOrders).toBe(3);
  });

  it('how many are low on stock reaches the model before the cut, not only on rows of a list cut at 20', async () => {
    const out = await read();
    expect(out.lowStockProducts).toEqual({ count: 23, atOrBelow: 10 });
    expect(survivesEngineCut(out, '"lowStockProducts":{"count":23')).toBe(true);
    // "which are almost sold out?": the names reach the model too, not only their number
    expect(survivesEngineCut(out, 'A product with a long enough name 9')).toBe(true);
  });
});
