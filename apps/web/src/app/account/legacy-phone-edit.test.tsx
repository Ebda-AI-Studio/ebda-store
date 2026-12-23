// @vitest-environment jsdom
/**
 * An old stored phone that fails today's rule must not block an edit that leaves it alone (the API accepts it, PUT /auth/me
 * and PUT /addresses/:id via omitUnchangedLegacyPhones); a CHANGED bad number and a NEW address with a bad number stay refused.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnchorHTMLAttributes } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { h, none } = vi.hoisted(() => ({
  none: async () => ({ success: false }),
  h: {
    lang: { t: (en: string) => en, language: 'en' },
    url: (p: string) => `/en${p}`,
    auth: null as unknown,
    put: vi.fn(),
    post: vi.fn(),
    user: { id: 'u1', email: 'a@b.c', firstName: 'A', lastName: 'B', phone: '12345' },
    address: {
      id: 'ad1',
      firstName: 'A',
      lastName: 'B',
      address1: '5 Nile St',
      city: 'Cairo',
      state: 'Cairo',
      country: 'EG',
      phone: 'call after 5',
      isDefault: true,
    },
  },
}));

h.auth = { user: h.user, isAuthenticated: true, isLoading: false, refreshUser: none };
vi.mock('@/lib/api', () => ({
  api: {
    getProfile: async () => ({ success: true, data: { user: h.user } }),
    getSmsConsent: none,
    get: async (path: string) =>
      path === '/addresses'
        ? { success: true, data: { addresses: [h.address] } }
        : { success: false },
    put: (path: string, body: unknown) => h.put(path, body),
    post: (path: string, body: unknown) => h.post(path, body),
  },
}));
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => h.lang,
  translations: {},
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStoreUrl: () => h.url,
  useStore: () => ({ store: { id: 'store-1' } }),
}));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => h.auth,
}));
vi.mock('../../components/PasskeysCard', () => ({ default: () => null }));
const router = { push: () => undefined };
vi.mock('next/navigation', async () =>
  (await import('./test-navigation')).navigationMock({ useRouter: () => router })
);
vi.mock('next/link', () => ({
  default: (p: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...p} />,
}));

import { ToastProvider } from '@ebda/ui';
import ProfileClient from './profile/ProfileClient';
import AddressesClient from './addresses/AddressesClient';

const INVALID = /valid phone number/;
const ok = { success: true, data: {} };

beforeEach(() => {
  h.put.mockReset().mockResolvedValue(ok);
  h.post.mockReset().mockResolvedValue(ok);
});
afterEach(cleanup);

const wrap = (el: React.ReactNode) => render(<ToastProvider>{el}</ToastProvider>);

describe('profile with a legacy stored phone', () => {
  it('a name-only edit saves; a changed bad number is still refused', async () => {
    wrap(<ProfileClient />);
    const phone = (await screen.findByDisplayValue('12345')) as HTMLInputElement;
    fireEvent.submit(phone.form!);
    await waitFor(() => expect(h.put).toHaveBeenCalledTimes(1));
    expect(h.put.mock.calls[0][1]).toMatchObject({ phone: '12345' });

    fireEvent.change(phone, { target: { value: '12346' } });
    fireEvent.submit(phone.form!);
    expect((await screen.findAllByText(INVALID)).length).toBeGreaterThan(0);
    expect(h.put).toHaveBeenCalledTimes(1);
  });
});

describe('addresses with a legacy stored phone', () => {
  async function openEdit() {
    wrap(<AddressesClient />);
    fireEvent.click(await screen.findByRole('button', { name: /^Edit$/ }));
    return (await screen.findByDisplayValue('call after 5')) as HTMLInputElement;
  }

  it('an edit that leaves the phone alone saves', async () => {
    const phone = await openEdit();
    fireEvent.submit(phone.form!);
    await waitFor(() => expect(h.put).toHaveBeenCalledTimes(1));
    expect(h.put.mock.calls[0][0]).toBe('/addresses/ad1');
  });

  it('a changed bad number on an edit is still refused', async () => {
    const phone = await openEdit();
    fireEvent.change(phone, { target: { value: '12' } });
    fireEvent.submit(phone.form!);
    expect((await screen.findAllByText(INVALID)).length).toBeGreaterThan(0);
    expect(h.put).not.toHaveBeenCalled();
  });

  it('a NEW address with a bad number is refused', async () => {
    wrap(<AddressesClient />);
    fireEvent.click((await screen.findAllByRole('button', { name: /add/i }))[0]);
    await screen.findByRole('heading', { name: /add/i }).catch(() => null);
    const box = document.querySelector('input[type="tel"]') as HTMLInputElement;
    fireEvent.change(box, { target: { value: 'call after 5' } });
    fireEvent.submit(box.form!);
    expect((await screen.findAllByText(INVALID)).length).toBeGreaterThan(0);
    expect(h.post).not.toHaveBeenCalled();
  });
});
