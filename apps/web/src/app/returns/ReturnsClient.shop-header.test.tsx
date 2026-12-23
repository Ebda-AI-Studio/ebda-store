// @vitest-environment jsdom
/**
 * RETURNS-LIST-1222: the signed-in return form reads the orders WITH the shop id. Without it the API answers 400
 * STORE_NOT_RESOLVED and the form said "no eligible orders" to a shopper with a delivered order. Through the real
 * api client, so the header itself is what is checked.
 */
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/returns' }));
vi.mock('../../components/StoreLink', () => ({
  default: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock('../../components', () => ({
  ShopChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CmsPageContent: (p: { fallback: () => React.ReactNode }) => <>{p.fallback()}</>,
}));
const SHOP = '11111111-1111-4111-8111-111111111111';
vi.mock('../../contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: '11111111-1111-4111-8111-111111111111', returnWindowDays: 14 } }),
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

import { api } from '../../lib/api';
import ReturnsClient from './ReturnsClient';

const delivered = { id: 'o1', orderNumber: '1001', status: 'delivered', items: [] };
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

/** The real API: an order read that names no shop is refused. */
const shopApi = async (_url: unknown, init?: RequestInit) =>
  new Headers(init?.headers).get('X-Store-ID') === SHOP
    ? answer(200, { success: true, data: { orders: [delivered], meta: { totalPages: 1 } } })
    : answer(400, { success: false, error: { code: 'STORE_NOT_RESOLVED', message: 'x' } });

beforeEach(() => api.setStoreId(SHOP));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the order list on the returns page', () => {
  it('names the shop, so the delivered order is offered', async () => {
    const fetchMock = vi.fn(shopApi);
    vi.stubGlobal('fetch', fetchMock);
    render(<ReturnsClient />);
    expect(await screen.findByRole('option', { name: /#1001/ })).toBeTruthy();
    const read = fetchMock.mock.calls.find(c => String(c[0]).includes('/public/orders'))!;
    expect(new Headers(read[1]?.headers).get('X-Store-ID')).toBe(SHOP);
  });

  const failures: Array<[string, () => Promise<Response>]> = [
    ['400', async () => answer(400, { success: false, error: { code: 'STORE_NOT_RESOLVED' } })],
    ['500', async () => answer(500, { success: false, error: { code: 'INTERNAL_ERROR' } })],
    ['a lost connection', async () => Promise.reject(new TypeError('network'))],
  ];
  for (const [name, failing] of failures) {
    it(`${name} is shown as a failure with a retry, never as "no orders"`, async () => {
      const fetchMock = vi.fn<typeof shopApi>(failing);
      vi.stubGlobal('fetch', fetchMock);
      render(<ReturnsClient />);
      expect(await screen.findByTestId('account-load-error')).toBeTruthy();
      expect(screen.queryByText(/No eligible orders found/)).toBeNull();
      fetchMock.mockImplementation(shopApi);
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByRole('option', { name: /#1001/ })).toBeTruthy();
      expect(screen.queryByTestId('account-load-error')).toBeNull();
    });
  }

  it('a later page that fails is a failure too, not a shorter list', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) =>
        String(url).includes('page=1&')
          ? answer(200, { success: true, data: { orders: [], meta: { totalPages: 2 } } })
          : answer(500, { success: false, error: { code: 'INTERNAL_ERROR' } })
      )
    );
    render(<ReturnsClient />);
    expect(await screen.findByTestId('account-load-error')).toBeTruthy();
    expect(screen.queryByText(/No eligible orders found/)).toBeNull();
  });
});
