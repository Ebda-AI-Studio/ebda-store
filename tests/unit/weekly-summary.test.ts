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
import { nothingToReport } from '@api/services/merchant-summary-numbers';

const data: WeeklySummaryData = {
  storeName: 'Amelia',
  orders: 12,
  delivered: 7,
  waiting: 3,
  cashWithCourier: 250000,
  currency: 'EGP',
  dashboardUrl: 'https://admin.example/stores/s1',
  unsubscribeUrl: 'https://api.example/unsub/s1.sig',
};

describe('weekly summary template', () => {
  it('Arabic: the four numbers, the dashboard button and the unsubscribe link', () => {
    const html = weeklySummaryTemplate.content(data, 'ar');
    expect(weeklySummaryTemplate.subject(data, 'ar')).toContain('12');
    for (const label of ['طلبات الأسبوع ده', 'اتوصّلت', 'كاش لسه مع شركة الشحن', 'طلبات مستنياك'])
      expect(html).toContain(label);
    expect(html).toContain('>12<');
    expect(html).toContain('>7<');
    expect(html).toContain('>3<');
    expect(html).toContain('href="https://admin.example/stores/s1"');
    expect(html).toContain('href="https://api.example/unsub/s1.sig"');
  });

  it('English: the same four numbers and links', () => {
    const html = weeklySummaryTemplate.content(data, 'en');
    expect(weeklySummaryTemplate.subject(data, 'en')).toBe('Your week in Amelia: 12 orders');
    for (const label of [
      'Orders this week',
      'Delivered',
      'Cash still with the courier',
      'Orders waiting for you',
    ])
      expect(html).toContain(label);
    expect(html).toContain('Unsubscribe from the weekly summary');
  });

  it('cash that is not known is left out, never shown as 0', () => {
    const html = weeklySummaryTemplate.content({ ...data, cashWithCourier: null }, 'en');
    expect(html).not.toContain('Cash still with the courier');
  });

  it('escapes the store name', () => {
    const html = weeklySummaryTemplate.content({ ...data, storeName: '<script>x</script>' }, 'en');
    expect(html).not.toContain('<script>');
  });
});

describe('nothing to report', () => {
  const base = { orders: 0, delivered: 0, cashWithCourier: 0, waiting: 0 };
  it('is only a week with no orders, none delivered, none waiting and no cash at the courier', () => {
    expect(nothingToReport(base)).toBe(true);
    expect(nothingToReport({ ...base, cashWithCourier: null })).toBe(true);
    expect(nothingToReport({ ...base, orders: 1 })).toBe(false);
    expect(nothingToReport({ ...base, delivered: 1 })).toBe(false);
    expect(nothingToReport({ ...base, waiting: 1 })).toBe(false);
    expect(nothingToReport({ ...base, cashWithCourier: 100 })).toBe(false);
  });
});

describe("the numbers are the dashboard's own", () => {
  const src = readFileSync(
    new URL('../../apps/api/src/services/merchant-summary-numbers.ts', import.meta.url),
    'utf8'
  );
  it('reads each figure from the function behind its screen, with no query of its own for orders, delivered or cash', () => {
    expect(src).toMatch(/AnalyticsService\.getDashboardStats/);
    expect(src).toMatch(/AnalyticsService\.getOrdersByStatus/);
    expect(src).toMatch(/codReconciliationService\.getReport/);
    expect(src).toMatch(/OrderService\.listWhere/);
    expect(src).not.toMatch(/groupBy|\$queryRaw|\.aggregate\(/);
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
