// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render, cleanup } from '@testing-library/react';

const auth = { isAuthenticated: false, isLoading: true };
const getOrders = vi.fn();
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/lib/api', () => ({ api: { getOrders: () => getOrders(), get: vi.fn() } }));
vi.mock('../../../contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 's' } }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: (e: string) => e, language: 'en' }),
}));
vi.mock('../../../hooks/useLocalePrice', () => ({
  useLocalePrice: () => (n: number) => String(n),
}));
vi.mock('../../../components/StoreLink', () => ({
  default: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock('next/image', () => ({ default: () => null }));
vi.mock('@/lib/format-date', () => ({ formatDate: () => '' }));
vi.mock('@/lib/order-labels', () => ({ orderStatusLabel: () => '' }));
import OrdersClient from './OrdersClient';

afterEach(() => {
  cleanup();
  getOrders.mockReset();
  auth.isAuthenticated = false;
  auth.isLoading = true;
  vi.useRealTimers();
});

describe('STORE-QA-43 account orders makes no authed call for a guest', () => {
  it.each([false, true])(
    'waits for auth and only loads for an authenticated shopper (%s)',
    async (signedIn: boolean) => {
      vi.useFakeTimers();
      getOrders.mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, 50));
        return {
          success: true,
          data: {
            orders: [
              {
                id: 'fixture-order',
                orderNumber: 'TEST-42',
                createdAt: '2026-01-01',
                total: 150,
                status: 'confirmed',
              },
            ],
          },
        };
      });
      const { rerender, queryByText } = render(<OrdersClient />);
      // Auth can expose a previous signed-in value while it is still refreshing.
      auth.isAuthenticated = true;
      rerender(<OrdersClient />);
      await act(async () => void (await vi.advanceTimersByTimeAsync(2500)));
      expect(getOrders).not.toHaveBeenCalled();

      auth.isAuthenticated = signedIn;
      auth.isLoading = false;
      rerender(<OrdersClient />);
      await act(async () => void (await vi.advanceTimersByTimeAsync(2500)));
      if (signedIn) {
        expect(getOrders).toHaveBeenCalledTimes(1);
        expect(queryByText('#TEST-42')).not.toBeNull();
      } else {
        expect(getOrders).not.toHaveBeenCalled();
        expect(queryByText('#TEST-42')).toBeNull();
      }
    }
  );
});
