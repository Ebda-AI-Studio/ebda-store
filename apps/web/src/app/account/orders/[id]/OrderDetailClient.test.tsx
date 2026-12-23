// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import OrderDetailClient from './OrderDetailClient';

const { getOrder } = vi.hoisted(() => ({ getOrder: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { getOrder }, API_URL: '' }));
vi.mock('next/navigation', async () => {
  const params = { id: 'o1' };
  return (await import('../../test-navigation')).navigationMock({ useParams: () => params });
});
vi.mock('next/image', () => ({ default: () => null }));
vi.mock('../../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'ar', t: (_en: string, ar: string) => ar }),
  translations: {},
}));
vi.mock('../../../../contexts/StoreContext', () => ({
  useStoreUrl: () => (path: string) => path,
  useStore: () => ({ store: { id: 'store-1', timezone: 'Africa/Cairo', theme: {} } }),
}));
vi.mock('../../../../hooks/useLocalePrice', () => ({
  useLocalePrice: () => (amount: number) => `EGP ${amount}`,
}));
vi.mock('../../../../components/StoreLink', () => ({ default: () => null }));
vi.mock('../../../../components/commerce/ReorderOrderButton', () => ({
  ReorderOrderButton: () => null,
}));
vi.mock('../../../../templates/shared/WaMeButtons', () => ({
  WaMeOrderQuestionButton: () => null,
}));

afterEach(cleanup);

const order = {
  id: 'o1',
  storeId: 'store-1',
  orderNumber: '1',
  status: 'pending',
  paymentStatus: 'unpaid',
  shippingAddress: {},
  createdAt: '2026-12-21T10:00:00Z',
  subtotal: 173,
  total: 173,
  shipping: 0,
  tax: 0,
  discount: 0,
  couponDiscount: 0,
  items: [],
  payments: [],
};

const deliveryPick = async (over: Record<string, unknown>) => {
  getOrder.mockResolvedValue({ success: true, data: { order: { ...order, ...over } } });
  render(<OrderDetailClient />);
  await screen.findByRole('heading', { name: 'عنوان الشحن' });
  return screen.queryByTestId('order-delivery-pick')?.textContent ?? null;
};

it.each([
  // a store with delivery dates: the line already carries its date
  ['الجمعة 25 ديسمبر، مسا (6:00 م–8:00 م)', 'الجمعة 25 ديسمبر، مسا (6:00 م–8:00 م)'],
  // today / tomorrow windows: the word becomes the day it stood for when the order was placed (Monday 21 December in Cairo)
  ['غدًا, مسا (6:00 م–8:00 م)', 'الثلاثاء 22 ديسمبر, مسا (6:00 م–8:00 م)'],
  ['Today, Evening (6:00 PM–8:00 PM)', 'Mon 21 Dec, Evening (6:00 PM–8:00 PM)'],
])('shows the delivery pick %s', async (deliveryLine, shown) => {
  expect(await deliveryPick({ deliveryLine })).toBe(`معاد التوصيل: ${shown}`);
});

it('counts the day on the shop clock, not in UTC', async () => {
  // 23:30 UTC is already the 22nd in Cairo
  const shown = await deliveryPick({
    createdAt: '2026-12-21T23:30:00Z',
    deliveryLine: 'Tomorrow, Evening (6:00 PM–8:00 PM)',
  });
  expect(shown).toContain('Wed 23 Dec');
});

it('shows no delivery line when there was no pick, or on a cancelled order', async () => {
  expect(await deliveryPick({ deliveryLine: null })).toBeNull();
  cleanup();
  const deliveryLine = 'الجمعة 25 ديسمبر';
  expect(await deliveryPick({ deliveryLine, status: 'cancelled' })).toBeNull();
});

it('shows the COD method once while keeping pending status and distinct gateway details', async () => {
  getOrder.mockResolvedValue({
    success: true,
    data: {
      order: {
        ...order,
        payments: [
          { id: 'p1', provider: 'cod', method: 'cod', status: 'cod_pending', amount: 173 },
          { id: 'p2', provider: 'paymob', method: 'card', status: 'failed', amount: 173 },
        ],
      },
    },
  });
  render(<OrderDetailClient />);
  const heading = await screen.findByRole('heading', { name: 'معلومات الدفع' });
  const text = heading.parentElement?.parentElement?.textContent ?? '';
  expect(text.match(/الدفع عند الاستلام/g)).toHaveLength(1);
  expect(text).toContain('قيد الانتظار');
  expect(text).toContain('باي موب');
  expect(text).toContain('بطاقة');
  expect(text).toContain('فشل');
});

// A phone order the merchant marked paid by hand: provider `cod`, and the method says how the money really came in.
it.each([
  ['bank_transfer', 'تحويل بنكي'],
  ['cash', 'كاش'],
])('names a payment recorded by hand as %s, never as cash on delivery', async (method, word) => {
  getOrder.mockResolvedValue({
    success: true,
    data: {
      order: {
        ...order,
        status: 'confirmed',
        paymentStatus: 'paid',
        payments: [{ id: 'p1', provider: 'cod', method, status: 'completed', amount: 173 }],
      },
    },
  });
  render(<OrderDetailClient />);
  const heading = await screen.findByRole('heading', { name: 'معلومات الدفع' });
  const text = heading.parentElement?.parentElement?.textContent ?? '';
  expect(text.split(word)).toHaveLength(2);
  expect(text).not.toContain('الدفع عند الاستلام');
  expect(text).not.toContain('وسيلة أخرى');
});

it('uses the Arabic catalog name or the purchased name in both layouts without repricing', async () => {
  getOrder.mockResolvedValue({
    success: true,
    data: {
      order: {
        ...order,
        items: [
          {
            id: 'i1',
            productId: 'product-1',
            productName: 'Purchased Bracelet',
            quantity: 2,
            price: 73,
            product: { name: 'Renamed Bracelet', nameAr: 'إسورة هادية', price: 900, images: [] },
          },
          {
            id: 'i2',
            productId: 'product-2',
            productName: 'Purchased Necklace',
            quantity: 1,
            price: 27,
            product: { name: 'Renamed Necklace', nameAr: '   ', images: [] },
          },
          {
            id: 'i3',
            productId: 'product-3',
            productName: 'Purchased Ring',
            quantity: 1,
            price: 10,
            product: null,
          },
        ],
      },
    },
  });
  render(<OrderDetailClient />);
  expect(await screen.findAllByText('إسورة هادية')).toHaveLength(2);
  expect(screen.getAllByText('Purchased Necklace')).toHaveLength(2);
  expect(screen.getAllByText('Purchased Ring')).toHaveLength(2);
  expect(screen.queryByText('Renamed Necklace')).toBeNull();
  expect(screen.getByText('EGP 73')).toBeTruthy();
  expect(screen.getByText('EGP 73 x 2')).toBeTruthy();
  expect(screen.getAllByText('EGP 146')).toHaveLength(2);
  expect(screen.queryByText(/EGP 900/)).toBeNull();
});
