import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

type Messages = {
  orders: { list: { title: string } };
  stores: { dashboard: { loadingTitle: string } };
  billingLedger?: { empty: string };
};
const load = (l: string): Messages =>
  JSON.parse(readFileSync(`apps/admin/src/i18n/messages/${l}.json`, 'utf8'));

describe('STORE-QA-18/28 admin copy', () => {
  for (const l of ['en', 'ar']) {
    it(`${l}: the store orders page is titled "Orders", not "Store Orders"`, () => {
      const m = load(l);
      expect(m.orders.list.title).not.toMatch(/Store Orders|طلبات المتجر الخاصة/);
    });
  }
  it('en: the store loading title and the orders title are short', () => {
    const m = load('en');
    expect(m.orders.list.title).toBe('Orders');
    expect(m.stores.dashboard.loadingTitle).toBe('Store');
  });
});
