/**
 * Merchant mails 1216 (register rows 3263 weekly summary, 3248 trial email): the templates, and that the numbers come from the
 * dashboard's own functions (no second calculation). The once-per-week claim, the cron selection and the per-store rules run on
 * workerd + D1: apps/api/workers-do/weekly-summary-{claim,cron}-d1.test.ts.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  weeklySummaryTemplate,
  type WeeklySummaryData,
} from '@api/services/email-templates/weekly-summary';
import {
  lifecycleTemplate,
  type LifecycleEmailData,
} from '@api/services/email-templates/lifecycle';
import { nothingToReport, ordersAndDelivered } from '@api/services/merchant-summary-numbers';

const data: WeeklySummaryData = {
  storeName: 'Amelia',
  orders: 12,
  delivered: 7,
  waiting: 3,
  currency: 'EGP',
  dashboardUrl: 'https://admin.example/stores/s1',
  unsubscribeUrl: 'https://api.example/unsub/s1.sig',
};

describe('weekly summary template', () => {
  it('Arabic: the three numbers, the dashboard button and the unsubscribe link', () => {
    const html = weeklySummaryTemplate.content(data, 'ar');
    expect(weeklySummaryTemplate.subject(data, 'ar')).toContain('12');
    for (const label of ['طلبات اتعملت الأسبوع ده', 'طلبات اتوصّلت الأسبوع ده', 'طلبات مستنياك'])
      expect(html).toContain(label);
    expect(html).not.toContain('كاش لسه مع شركة الشحن'); // no courier-cash line: no trustworthy figure exists
    expect(html).toContain('>12<');
    expect(html).toContain('>7<');
    expect(html).toContain('>3<');
    expect(html).toContain('href="https://admin.example/stores/s1"');
    expect(html).toContain('href="https://api.example/unsub/s1.sig"');
  });

  it('English: the same three numbers and links, and no courier-cash line', () => {
    const html = weeklySummaryTemplate.content(data, 'en');
    expect(weeklySummaryTemplate.subject(data, 'en')).toBe('Your week in Amelia: 12 orders');
    for (const label of [
      'Orders placed this week',
      'Orders delivered this week',
      'Orders waiting for you',
    ])
      expect(html).toContain(label);
    expect(html).not.toContain('courier');
    expect(html).toContain('Unsubscribe from the weekly summary');
  });

  it('escapes the store name', () => {
    const html = weeklySummaryTemplate.content({ ...data, storeName: '<script>x</script>' }, 'en');
    expect(html).not.toContain('<script>');
  });
});

describe('nothing to report', () => {
  const base = { orders: 0, deliveredInWindow: 0, waiting: 0 };
  it('is only a week with no orders, none delivered and none waiting', () => {
    expect(nothingToReport(base)).toBe(true);
    expect(nothingToReport({ ...base, orders: 1 })).toBe(false);
    expect(nothingToReport({ ...base, deliveredInWindow: 1 })).toBe(false);
    expect(nothingToReport({ ...base, waiting: 1 })).toBe(false);
  });
});

describe("the numbers are the dashboard's own", () => {
  const src = readFileSync(
    new URL('../../apps/api/src/services/merchant-summary-numbers.ts', import.meta.url),
    'utf8'
  );
  it('reads orders and delivered from ONE orders-by-status read, waiting from the orders list filter, and states no courier cash', () => {
    expect(src).toMatch(/AnalyticsService\.getOrdersByStatus/);
    expect(src).not.toMatch(/AnalyticsService\.getDashboardStats/); // a second population for `orders`
    expect(src).not.toMatch(/codReconciliationService/); // the COD total is over every shipment ever, not this week's courier cash
    expect(src).toMatch(/OrderService\.listWhere/);
    expect(src).not.toMatch(/groupBy|\.aggregate\(|\.\$query|\.\$execute/); // no raw SQL or aggregate of its own
  });
  it('orders and delivered come from the same fixed set of orders, so delivered is part of orders', () => {
    // one window: 7 delivered, 3 shipped, 2 pending, 4 cancelled, 1 refunded, 1 awaiting payment confirmation
    const byStatus = [
      { status: 'delivered', count: 7 },
      { status: 'shipped', count: 3 },
      { status: 'pending', count: 2 },
      { status: 'cancelled', count: 4 },
      { status: 'refunded', count: 1 },
      { status: 'awaiting_payment_confirmation', count: 1 },
    ];
    expect(ordersAndDelivered(byStatus)).toEqual({ orders: 12, delivered: 7 });
    // cancelled orders never make `delivered` larger than `orders`
    expect(ordersAndDelivered([{ status: 'cancelled', count: 5 }])).toEqual({
      orders: 0,
      delivered: 0,
    });
    expect(ordersAndDelivered([])).toEqual({ orders: 0, delivered: 0 });
    for (const rows of [byStatus, [{ status: 'delivered', count: 2 }]]) {
      const n = ordersAndDelivered(rows);
      expect(n.delivered).toBeLessThanOrEqual(n.orders);
    }
  });
});

describe('trial email shows what the shop did (row 3248)', () => {
  const base: LifecycleEmailData = {
    kind: 'trial_recap',
    storeName: 'Amelia',
    links: {
      products: 'p',
      payment: 'pay',
      storefront: 's',
      billing: 'https://b.example',
      dashboard: 'd',
    },
    unsubscribeUrl: 'https://u.example',
    daysLeft: 3,
  };
  it('with orders: the order figures lead, in Arabic and English', () => {
    const ar = lifecycleTemplate.content(
      { ...base, trialFigures: { orders: 9, delivered: 4 } },
      'ar'
    );
    expect(ar).toContain('وصلك 9 طلب');
    expect(ar).toContain('واتوصّل منهم 4');
    const en = lifecycleTemplate.content(
      { ...base, trialFigures: { orders: 9, delivered: 4 } },
      'en'
    );
    expect(en).toContain('you received 9 orders, 4 of them delivered');
  });
  it('with recovered carts too: both are said', () => {
    const en = lifecycleTemplate.content(
      { ...base, recoveredCarts: 2, trialFigures: { orders: 5, delivered: 1 } },
      'en'
    );
    expect(en).toContain('5 orders');
    expect(en).toContain('brought 2 carts back');
  });
  it('with none: an honest short line, no longer "no carts recovered"', () => {
    const ar = lifecycleTemplate.content(
      { ...base, trialFigures: { orders: 0, delivered: 0 } },
      'ar'
    );
    expect(ar).toContain('لسه مفيش طلبات وصلت خلال التجربة');
    expect(ar).not.toContain('لسه مفيش سلات مسترجعة');
    const en = lifecycleTemplate.content(
      { ...base, trialFigures: { orders: 0, delivered: 0 } },
      'en'
    );
    expect(en).toContain('No orders have come in during the trial yet');
  });
  it('figures that were not read: no sentence about orders at all, never a wrong "no orders"', () => {
    for (const lang of ['ar', 'en'] as const) {
      const none = lifecycleTemplate.content(base, lang); // trialFigures undefined, no carts
      expect(none, lang).not.toContain('لسه مفيش طلبات');
      expect(none, lang).not.toContain('No orders have come in');
      expect(none, lang).not.toMatch(/\b0 orders\b|وصلك 0 /);
      // the mail still has its heading, the billing button and the unsubscribe line
      expect(none, lang).toContain('https://b.example');
      expect(none, lang).toContain('https://u.example');
    }
    const en = lifecycleTemplate.content({ ...base, recoveredCarts: 3 }, 'en');
    expect(en).toContain('brought 3 carts back'); // carts are a fact of their own and are still said
  });
  it('figures that were read and are zero still say so plainly (the sentence is only dropped when unknown)', () => {
    expect(
      lifecycleTemplate.content({ ...base, trialFigures: { orders: 0, delivered: 0 } }, 'en')
    ).toContain('No orders have come in');
  });
});
