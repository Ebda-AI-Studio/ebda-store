// @vitest-environment jsdom
/** Register row 732: a bad phone on the profile page is said under the field, in the shopper's language, and nothing is sent. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

const h = vi.hoisted(() => ({
  put: vi.fn(),
  lang: { current: 'ar' as 'en' | 'ar' },
  toastError: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: { put: h.put, post: vi.fn() } }));
// one stable object: a fresh user per render would re-run the profile effect forever
vi.mock('../../../contexts/AuthContext', () => {
  const auth = {
    user: { id: 'u1', email: 'a@b.test', firstName: 'Mona', lastName: 'T', phone: '' },
    isAuthenticated: true,
    isLoading: false,
    refreshUser: vi.fn(),
  };
  return { useAuth: () => auth };
});
vi.mock('../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: (en: string, ar: string) => (h.lang.current === 'ar' ? ar : en) }),
}));
vi.mock('../../../contexts/StoreContext', () => ({ useStoreUrl: () => (p: string) => p }));
vi.mock('../../../components/PasswordChecklist', () => ({ PasswordChecklist: () => null }));
vi.mock('next/navigation', () => {
  const router = { push: vi.fn() }; // stable: it is an effect dependency
  return { useRouter: () => router };
});
vi.mock('@ebda/ui', () => ({
  Button: ({
    isLoading: _l,
    ...p
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { isLoading?: boolean }) => <button {...p} />,
  Input: ({
    error,
    label,
    ...p
  }: React.InputHTMLAttributes<HTMLInputElement> & { error?: string; label?: string }) => (
    <label>
      {label}
      <input aria-label={label} {...p} />
      {error ? <span role="alert">{error}</span> : null}
    </label>
  ),
  useToast: () => ({ success: vi.fn(), error: h.toastError, toasts: [], removeToast: vi.fn() }),
}));

import ProfileClient from './ProfileClient';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function saveWith(phone: string) {
  render(<ProfileClient />);
  const field = (await screen.findByLabelText(
    h.lang.current === 'ar' ? 'رقم الموبايل' : 'Phone'
  )) as HTMLInputElement;
  fireEvent.change(field, { target: { value: phone } });
  fireEvent.submit(field.closest('form')!);
}

describe('profile form: phone', () => {
  it('ar: "123" shows the address-form sentence under the field and sends nothing', async () => {
    h.lang.current = 'ar';
    await saveWith('123');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'اكتب رقم موبايل صحيح (مثال: 01012345678)'
    );
    expect(h.put).not.toHaveBeenCalled();
  });
  it('en: the same, in English', async () => {
    h.lang.current = 'en';
    await saveWith('123');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Please enter a valid phone number (e.g. 01012345678)'
    );
  });
});
