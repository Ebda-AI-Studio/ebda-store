// @vitest-environment jsdom
// Row 639 (QA-SIGNEDIN-2026-11-19): one named test per merchant-QA finding that had none. STORE-QA-4 and -12 are named in
// _components/pulse-format.test.ts and products/_components/ProductsTable.columns.test.tsx; STORE-QA-3 was retracted by the audit
// (the order sat in the previous 7-day window).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

let locale = 'ar';
vi.mock('next-intl', () => ({ useLocale: () => locale }));
vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));
vi.mock('@/components/OrderStatusBadge', () => ({ OrderStatusBadge: () => null }));

import { TopProductsTable } from './TopProductsTable';
import { RecentOrdersCard } from './RecentOrdersCard';
import type { RecentOrder, TopProduct } from './types';

afterEach(cleanup);

describe('STORE-QA-8 one name per product per locale', () => {
  const p = {
    id: 'p1',
    name: 'Low Tide Ring',
    nameAr: 'خاتم الجَزر',
    image: null,
    revenue: 4850,
    sold: 1,
  } as unknown as TopProduct;
  it('the analytics top-products list shows the Arabic name in ar and the English name in en', () => {
    locale = 'ar';
    const { unmount } = render(<TopProductsTable products={[p]} />);
    expect(screen.getByText('خاتم الجَزر')).toBeTruthy();
    expect(screen.queryByText('Low Tide Ring')).toBeNull();
    unmount();
    locale = 'en';
    render(<TopProductsTable products={[p]} />);
    expect(screen.getByText('Low Tide Ring')).toBeTruthy();
  });
  it('a product with no Arabic name falls back to its English name, never a blank', () => {
    locale = 'ar';
    render(<TopProductsTable products={[{ ...p, nameAr: '' } as TopProduct]} />);
    expect(screen.getByText('Low Tide Ring')).toBeTruthy();
  });
});

describe('STORE-QA-5 order codes keep their own direction inside an RTL row', () => {
  it('the order number is a left-to-right island so ORD-… does not reorder around the bullet and name', () => {
    locale = 'ar';
    const order = {
      id: 'o1',
      orderNumber: 'ORD-TOBCT4-DRHWY',
      total: 4850,
      status: 'confirmed',
      customer: { firstName: 'اختبار', lastName: 'جودة' },
    } as unknown as RecentOrder;
    render(<RecentOrdersCard orders={[order]} />);
    const code = screen.getByText(/ORD-TOBCT4-DRHWY/);
    expect(code.closest('[dir="ltr"]') ?? (code.tagName === 'BDI' ? code : null)).not.toBeNull();
  });
});
