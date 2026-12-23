// @vitest-environment jsdom
/**
 * A failed read on an account page is said as a failure with a retry, never as "no saved addresses",
 * "this store does not offer a wallet" or a wholesale application form.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  user: { id: 'c1' },
  store: { id: 'store-1', timezone: 'Africa/Cairo', theme: {} },
  lang: { t: (en: string) => en, language: 'en' },
  url: (p: string) => p,
  router: { push: () => undefined },
  get: vi.fn(),
  wallet: vi.fn(),
  history: vi.fn(),
  status: vi.fn(),
  products: vi.fn(),
}));

vi.mock('@/lib/api', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: {
    get: h.get,
    getWallet: h.wallet,
    getWalletTransactions: h.history,
    getWholesaleStatus: h.status,
    getWholesaleProducts: h.products,
  },
}));
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => h.lang,
  translations: {},
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStoreUrl: () => h.url,
  useStore: () => ({ store: h.store }),
}));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: h.user, isAuthenticated: true, isLoading: false }),
}));
vi.mock('../../contexts/FeatureContext', () => ({
  useFeatures: () => ({ isEnabled: () => true }),
}));
vi.mock('../../hooks/useLocalePrice', () => ({
  useLocalePrice: () => (n: number) => `EGP ${n}`,
}));
vi.mock('next/navigation', async () =>
  (await import('./test-navigation')).navigationMock({ useRouter: () => h.router })
);
vi.mock('next/link', () => ({
  default: (p: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...p} />,
}));

import { ToastProvider } from '@ebda/ui';
import AddressesClient from './addresses/AddressesClient';
import WalletClient from './wallet/WalletClient';
import WholesaleClient from './wholesale/WholesaleClient';

const failed = { success: false, error: { code: 'NETWORK_ERROR', message: 'Network error' } };

beforeEach(() => {
  for (const fn of [h.get, h.wallet, h.history, h.status, h.products]) fn.mockReset();
});
afterEach(cleanup);

const retry = () => fireEvent.click(screen.getByText('Try again'));
const PART = 'This part did not load. Try again.';

describe('account pages after a failed read', () => {
  it('addresses: a failure, not an empty address book', async () => {
    h.get
      .mockResolvedValueOnce(failed)
      .mockResolvedValue({ success: true, data: { addresses: [] } });
    render(
      <ToastProvider>
        <AddressesClient />
      </ToastProvider>
    );
    await screen.findByTestId('account-load-error');
    expect(screen.queryByText('No addresses saved')).toBeNull();
    // Nothing to add to a list nobody has read.
    expect(screen.queryByRole('button', { name: /Add/ })).toBeNull();

    retry();
    // The true empty book, with its way to add one.
    expect(await screen.findByText('No addresses saved')).toBeTruthy();
    expect(screen.queryByTestId('account-load-error')).toBeNull();
    expect(screen.getByText('Add Your First Address')).toBeTruthy();
  });

  it('wallet: a store really without a wallet still says so', async () => {
    h.user = { id: 'c2' }; // the summary is cached per shopper
    h.wallet.mockResolvedValue({
      success: false,
      error: { code: 'FEATURE_DISABLED', message: 'off' },
    });
    render(<WalletClient />);
    expect(await screen.findByText('This store does not offer a wallet.')).toBeTruthy();
    expect(screen.queryByTestId('account-load-error')).toBeNull();
  });

  it('wallet: a failed "load more" says so about the part, with a retry', async () => {
    h.user = { id: 'c3' };
    h.wallet.mockResolvedValue({
      success: true,
      data: { balance: 500, checkoutAvailable: true },
    });
    h.history
      .mockResolvedValueOnce({ success: true, data: { transactions: [], nextCursor: 'n1' } })
      .mockResolvedValue(failed);
    render(<WalletClient />);
    fireEvent.click(await screen.findByText('Load more'));
    expect((await screen.findByTestId('account-load-error')).textContent).toContain(PART);
    expect(screen.queryByText('Load more')).toBeNull();
    retry();
    await waitFor(() => expect(h.history).toHaveBeenCalledTimes(3));
    expect(h.history).toHaveBeenLastCalledWith('store-1', 'n1');
  });

  it('wallet: a failed history has a retry', async () => {
    h.user = { id: 'c5' };
    h.wallet.mockResolvedValue({
      success: true,
      data: { balance: 500, checkoutAvailable: true },
    });
    h.history
      .mockResolvedValueOnce(failed)
      .mockResolvedValue({ success: true, data: { transactions: [], nextCursor: null } });
    render(<WalletClient />);
    expect((await screen.findByTestId('account-load-error')).textContent).toContain(PART);
    retry();
    expect(await screen.findByText('No wallet activity yet.')).toBeTruthy();
  });

  it.each(['UNKNOWN', 'INTERNAL_ERROR'])(
    'wallet: an answer with code %s is a failed read',
    async code => {
      h.user = { id: code };
      h.wallet.mockResolvedValue({ success: false, error: { code, message: 'x' } });
      render(<WalletClient />);
      await screen.findByTestId('account-load-error');
      expect(screen.queryByText('This store does not offer a wallet.')).toBeNull();
    }
  );

  it('wholesale: a buyer with no product list (NOT_FOUND) gets no error', async () => {
    h.status.mockResolvedValue({
      success: true,
      data: { isWholesale: true, application: { status: 'approved', businessName: 'X' } },
    });
    h.products.mockResolvedValue({
      success: false,
      error: { code: 'NOT_FOUND', message: 'Not found' },
    });
    render(<WholesaleClient />);
    await screen.findByText(/Your account has wholesale access/);
    await waitFor(() => expect(h.products).toHaveBeenCalled());
    // Let the answer land before looking for an error it must not cause.
    await act(() => new Promise(resolve => setTimeout(resolve, 0)));
    expect(screen.queryByTestId('account-load-error')).toBeNull();
  });

  it('wholesale: a buyer really not yet approved still gets the form', async () => {
    h.status.mockResolvedValue({
      success: true,
      data: { isWholesale: false, application: null },
    });
    const { container } = render(<WholesaleClient />);
    await screen.findByText('Wholesale account');
    await waitFor(() => expect(container.querySelector('form')).not.toBeNull());
    expect(screen.queryByTestId('account-load-error')).toBeNull();
  });

  it('wallet: a failure, not "this store does not offer a wallet"', async () => {
    h.user = { id: 'c4' }; // its own shopper: a cached good answer would hide the failure
    h.wallet
      .mockResolvedValueOnce(failed)
      .mockResolvedValue({ success: true, data: { balance: 500, checkoutAvailable: true } });
    h.history.mockResolvedValue({ success: true, data: { transactions: [], nextCursor: null } });
    render(<WalletClient />);
    // The whole page did not load: it keeps the page sentence.
    expect((await screen.findByTestId('account-load-error')).textContent).toContain(
      'This did not load. Check your connection'
    );
    expect(screen.queryByText('This store does not offer a wallet.')).toBeNull();

    retry();
    expect(await screen.findByText('EGP 500')).toBeTruthy();
  });

  it('wholesale: a failure, not the application form', async () => {
    h.status.mockResolvedValueOnce(failed).mockResolvedValue({
      success: true,
      data: { isWholesale: true, application: { status: 'approved', businessName: 'X' } },
    });
    h.products.mockResolvedValueOnce(failed).mockResolvedValue({
      success: true,
      data: { products: [{ id: 'p1', name: 'Bulk tea', slug: 'bulk-tea', price: 8000, moq: 12 }] },
    });
    const { container } = render(<WholesaleClient />);
    await screen.findByTestId('account-load-error');
    expect(container.querySelector('form')).toBeNull();

    retry();
    // The status now reads; the product list fails once and has its own retry.
    await screen.findByText(/Your account has wholesale access/);
    expect((await screen.findByTestId('account-load-error')).textContent).toContain(PART);
    retry();
    expect(await screen.findByTestId('wholesale-catalog')).toBeTruthy();
  });
});
