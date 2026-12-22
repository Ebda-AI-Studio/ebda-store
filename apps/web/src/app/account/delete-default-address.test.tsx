// @vitest-environment jsdom
/**
 * Deleting the default address: the store makes another one the default, and the page shows that without a reload.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnchorHTMLAttributes } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const h = vi.hoisted(() => ({
  lang: { t: (en: string) => en, language: 'en' },
  url: (p: string) => p,
  auth: { user: { id: 'u1' }, isAuthenticated: true, isLoading: false },
  router: { push: () => undefined },
  get: vi.fn(),
  del: vi.fn(),
}));

vi.mock('@/lib/api', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: h.get, delete: h.del },
}));
vi.mock('../../contexts/LanguageContext', () => ({ useLanguage: () => h.lang, translations: {} }));
vi.mock('../../contexts/StoreContext', () => ({
  useStoreUrl: () => h.url,
  useStore: () => ({ store: { id: 'store-1' } }),
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => h.auth }));
vi.mock('next/navigation', () => ({
  useRouter: () => h.router,
  usePathname: () => '/account/addresses',
}));
vi.mock('next/link', () => ({
  default: (p: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...p} />,
}));

import { ToastProvider } from '@ebda/ui';
import AddressesClient from './addresses/AddressesClient';

const address = (id: string, firstName: string, isDefault: boolean) => ({
  id,
  firstName,
  lastName: 'Shopper',
  address1: '1 Example Street',
  city: 'Cairo',
  state: 'Cairo',
  country: 'Egypt',
  isDefault,
});
const listOf = (...addresses: unknown[]) => ({ success: true, data: { addresses } });

beforeEach(() => {
  h.get.mockReset();
  h.del.mockReset().mockResolvedValue({ success: true, data: {} });
});
afterEach(cleanup);

async function deleteFirst() {
  render(
    <ToastProvider>
      <AddressesClient />
    </ToastProvider>
  );
  await screen.findByText('First Shopper');
  fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0]);
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(h.del).toHaveBeenCalledWith('/addresses/a1'));
}

describe('deleting the default address', () => {
  it('shows the new default from the store', async () => {
    h.get
      .mockResolvedValueOnce(listOf(address('a1', 'First', true), address('a2', 'Second', false)))
      .mockResolvedValue(listOf(address('a2', 'Second', true)));
    await deleteFirst();
    // The only address left is the default, so there is nothing to set.
    await waitFor(() => expect(screen.queryByText('Set as Default')).toBeNull());
    expect(screen.getByText('Default')).toBeTruthy();
    expect(screen.queryByText('First Shopper')).toBeNull();
    expect(screen.getByText('Second Shopper')).toBeTruthy();
  });

  it('a list that cannot be read again does not bring the deleted address back', async () => {
    h.get
      .mockResolvedValueOnce(listOf(address('a1', 'First', true), address('a2', 'Second', false)))
      .mockResolvedValue({ success: false, error: { code: 'NETWORK_ERROR', message: 'x' } });
    await deleteFirst();
    // The page says the list was not read again, and keeps what it knows.
    await screen.findByTestId('account-load-error');
    expect(screen.queryByText('First Shopper')).toBeNull();
    expect(screen.getByText('Second Shopper')).toBeTruthy();
  });
});
