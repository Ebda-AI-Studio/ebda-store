// @vitest-environment jsdom
/** The return form names the order's products in the page's language, in the order picker and in the item list. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup, waitFor, fireEvent } from '@testing-library/react';

vi.mock('next/image', () => ({ default: () => null }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children?: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('../../components/StoreLink', () => ({
  default: ({ href, children }: { href: string; children?: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('../../components', () => ({
  ShopChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  // the request form is in the part that follows the page text
  CmsPageContent: ({ after }: { after?: React.ReactNode }) => <div>{after}</div>,
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 'store-1', returnWindowDays: 14 } }),
  useStoreContact: () => ({ email: 'shop@example.com' }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'ar', isRtl: true, t: (_en: string, ar: string) => ar }),
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock('../../hooks/useNumerals', () => ({ useNumerals: () => ({ localize: String }) }));
vi.mock('./GuestReturnForm', () => ({ default: () => null }));

import ReturnsClient from './ReturnsClient';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ORDER = {
  id: 'o1',
  orderNumber: 'ORD-1',
  status: 'delivered',
  total: 100,
  items: [
    {
      id: 'i1',
      productId: 'p1',
      quantity: 1,
      price: 100,
      productName: 'Calm Rings Bracelet',
      product: { name: 'Calm Rings Bracelet', nameAr: 'إسورة الحلقات الهادية' },
    },
  ],
};

describe('return form: product names follow the page language', () => {
  it('ar: the picker and the item list use the Arabic name', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 200,
        ok: true,
        json: async () => ({ success: true, data: { orders: [ORDER] } }),
      }))
    );
    const { container } = render(<ReturnsClient />);
    await waitFor(() => expect(container.querySelector('option[value="o1"]')).not.toBeNull());
    fireEvent.change(container.querySelector('select#return-order')!, { target: { value: 'o1' } });
    await waitFor(() => expect(container.querySelector('input[type="checkbox"]')).not.toBeNull());
    expect(container.querySelector('option[value="o1"]')!.textContent).toContain(
      'إسورة الحلقات الهادية'
    );
    expect(container.textContent).not.toContain('Calm Rings Bracelet');
  });
});
