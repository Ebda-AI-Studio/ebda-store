// @vitest-environment jsdom
/** The return form: a failed read is not "you have no orders", and an older delivered order can still be chosen. */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ getOrders: vi.fn() }));
vi.mock('../../lib/api', () => ({ API_URL: '', api: { getOrders: h.getOrders } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/returns' }));
vi.mock('../../components/StoreLink', () => ({
  default: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock('../../components', () => ({
  ShopChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CmsPageContent: (p: { fallback: () => React.ReactNode }) => <>{p.fallback()}</>,
}));
vi.mock('@ebda/ui', () => ({
  Button: (p: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...p} />,
  Select: (p: { options: Array<{ value: string; label: string }> }) => (
    <ul>
      {p.options.map(o => (
        <li key={o.value}>{o.label}</li>
      ))}
    </ul>
  ),
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 'store-1', returnWindowDays: 14 } }),
  useStoreContact: () => ({ email: 'shop@example.com' }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../contexts/LanguageContext', () => {
  const t = (en: string) => en;
  return { useLanguage: () => ({ language: 'en', isRtl: false, t }) };
});
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock('../../hooks/useNumerals', () => ({ useNumerals: () => ({ localize: String }) }));
vi.mock('./GuestReturnForm', () => ({ default: () => null }));

import ReturnsClient from './ReturnsClient';

const order = (n: number, status: string) => ({
  id: `o${n}`,
  orderNumber: String(n),
  status,
  items: [],
});
const page = (orders: unknown[], totalPages: number) => ({
  success: true,
  data: { orders, meta: { totalPages } },
});
const show = async () => {
  render(<ReturnsClient />);
  await act(async () => {
    await new Promise(r => setTimeout(r, 30));
  });
};

afterEach(() => {
  cleanup();
  h.getOrders.mockReset();
});

describe('the orders offered for a return', () => {
  it('a failed read says so and offers to try again', async () => {
    h.getOrders.mockResolvedValue({ success: false, error: { code: 'NETWORK_ERROR' } });
    await show();
    expect(screen.queryByText(/No eligible orders found/)).toBeNull();
    h.getOrders.mockResolvedValue(page([order(1001, 'delivered')], 1));
    fireEvent.click(screen.getByText('Try again'));
    await screen.findByText('#1001');
  });

  it('includes a delivered order beyond the first page', async () => {
    h.getOrders.mockImplementation(async (at?: { page: number }) =>
      (at?.page ?? 1) === 1
        ? page([order(1002, 'processing')], 2)
        : page([order(1001, 'delivered')], 2)
    );
    await show();
    await screen.findByText('#1001');
  });
});
