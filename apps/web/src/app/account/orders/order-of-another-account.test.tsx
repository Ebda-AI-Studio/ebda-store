// @vitest-environment jsdom
/** FORBIDDEN on the order page is an order of another account or an ended sign-in: never "you have been signed out" to a signed-in shopper. */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const { getOrder } = vi.hoisted(() => ({ getOrder: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { getOrder }, API_URL: '' }));
vi.mock('next/navigation', async () => {
  const params = { id: 'o1' };
  return (await import('../test-navigation')).navigationMock({
    usePathname: () => '/account/orders/o1',
    useParams: () => params,
  });
});
vi.mock('next/image', () => ({ default: () => null }));
vi.mock('../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', t: (en: string) => en }),
  translations: {},
}));
vi.mock('../../../contexts/StoreContext', () => ({
  useStoreUrl: () => (p: string) => p,
  useStore: () => ({ store: { id: 'store-1', timezone: 'Africa/Cairo', theme: {} } }),
}));
vi.mock('../../../hooks/useLocalePrice', () => ({ useLocalePrice: () => String }));
vi.mock('../../../components/StoreLink', () => ({ default: () => null }));
vi.mock('../../../components/commerce/ReorderOrderButton', () => ({
  ReorderOrderButton: () => null,
}));
vi.mock('../../../templates/shared/WaMeButtons', () => ({ WaMeOrderQuestionButton: () => null }));

import OrderDetailClient from './[id]/OrderDetailClient';

afterEach(cleanup);

it('says the order is not in this account and offers the sign-in that comes back here', async () => {
  getOrder.mockResolvedValue({ success: false, error: { code: 'FORBIDDEN', message: 'x' } });
  render(<OrderDetailClient />);
  expect(await screen.findByText(/This order is not in your account/)).toBeTruthy();
  expect(screen.queryByText(/signed out/)).toBeNull();
  expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe(
    '/auth/login?redirect=%2Faccount%2Forders%2Fo1'
  );
});

it('an expired sign-in (401) still reads as one', async () => {
  getOrder.mockResolvedValue({ success: false, error: { code: 'TOKEN_EXPIRED', message: 'x' } });
  render(<OrderDetailClient />);
  expect(await screen.findByText(/You have been signed out/)).toBeTruthy();
});
