// @vitest-environment jsdom
/** Register row 732: a bad phone on the settings page says the SAME localized sentence as the address form, under the field, and sends nothing. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';

const h = vi.hoisted(() => ({
  update: vi.fn(),
  lang: { current: 'ar' as 'en' | 'ar' },
  toastError: vi.fn(),
}));

vi.mock('@/lib/api', () => ({
  api: {
    getProfile: vi.fn(async () => ({
      success: true,
      data: { user: { id: 'u1', email: 'a@b.test', firstName: 'Mona', lastName: 'T', phone: '' } },
    })),
    getSmsConsent: vi.fn(async () => ({ success: false })),
    updateProfile: h.update,
    get: vi.fn(),
    post: vi.fn(),
  },
}));
vi.mock('../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({
    t: (en: string, ar: string) => (h.lang.current === 'ar' ? ar : en),
    language: h.lang.current,
  }),
  translations: new Proxy({}, { get: (_t, k) => String(k) }),
}));
vi.mock('../../../contexts/StoreContext', () => ({
  useStoreUrl: () => (p: string) => p,
  useStore: () => ({ store: { id: 'store-1' } }),
}));
vi.mock('../../../hooks/useLocalePrice', () => ({
  useLocalePrice: () => (n: number) => `EGP ${n}`,
}));
vi.mock('../../../components/PasskeysCard', () => ({ default: () => null }));
vi.mock('../../../components/PasswordChecklist', () => ({ PasswordChecklist: () => null }));
vi.mock('next/navigation', async () => (await import('../test-navigation')).navigationMock());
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

import SettingsClient from './SettingsClient';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function saveWith(phone: string) {
  render(<SettingsClient />);
  const field = (await screen.findByLabelText(
    h.lang.current === 'ar' ? 'رقم الموبايل' : 'Phone Number'
  )) as HTMLInputElement;
  fireEvent.change(field, { target: { value: phone } });
  fireEvent.submit(field.closest('form')!);
}

describe('settings profile form: phone', () => {
  it('ar: "123" shows the address-form sentence under the field and nothing is sent', async () => {
    h.lang.current = 'ar';
    await saveWith('123');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('اكتب رقم موبايل صحيح (مثال: 01012345678)');
    expect(h.update).not.toHaveBeenCalled();
    expect(h.toastError).toHaveBeenCalledWith(
      'معرفناش نحدّث',
      'اكتب رقم موبايل صحيح (مثال: 01012345678)'
    );
  });
  it('en: the same, in English', async () => {
    h.lang.current = 'en';
    await saveWith('123');
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        'Please enter a valid phone number (e.g. 01012345678)'
      )
    );
    expect(h.update).not.toHaveBeenCalled();
  });
  it('a valid number is sent', async () => {
    h.lang.current = 'en';
    h.update.mockResolvedValue({ success: true, data: { user: { phone: '01012345678' } } });
    await saveWith('01012345678');
    await waitFor(() => expect(h.update).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
