// @vitest-environment jsdom
/**
 * Both shopper forms that hold the phone number: when the API asks for a confirmation the password step opens in place, a right
 * password repeats the save, and a forgotten password has a way out in both languages.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnchorHTMLAttributes } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { h, none } = vi.hoisted(() => ({
  none: async () => ({ success: false }),
  h: {
    lang: 'en' as 'en' | 'ar',
    save: vi.fn(),
    post: vi.fn(),
    user: { id: 'u1', email: 'a@b.c', firstName: 'A', lastName: 'B', phone: '+201001234567' },
  },
}));

vi.mock('@/lib/api', () => ({
  api: {
    getProfile: async () => ({ success: true, data: { user: h.user } }),
    getSmsConsent: none,
    get: none,
    put: (_path: string, body: unknown) => h.save(body),
    updateProfile: (body: unknown) => h.save(body),
    post: h.post,
  },
}));
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({
    t: (en: string, ar: string) => (h.lang === 'ar' ? ar : en),
    language: h.lang,
  }),
  translations: {},
}));
vi.mock('../../contexts/StoreContext', () => ({
  useStoreUrl: () => (p: string) => `/${h.lang}${p}`,
  useStore: () => ({ store: { id: 'store-1' } }),
}));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: h.user, isAuthenticated: true, isLoading: false, refreshUser: none }),
}));
vi.mock('../../hooks/useLocalePrice', () => ({ useLocalePrice: () => String }));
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
import SettingsClient from './settings/SettingsClient';

const step = () => document.querySelector<HTMLFormElement>('[data-confirm-password]');
async function saveNewNumber(Page: () => React.ReactNode) {
  render(
    <ToastProvider>
      <Page />
    </ToastProvider>
  );
  const phone = (await screen.findByDisplayValue(h.user.phone)) as HTMLInputElement;
  fireEvent.change(phone, { target: { value: '+201112223334' } });
  fireEvent.submit(phone.form!);
  await waitFor(() => expect(step()).toBeTruthy());
}
function confirmWith(password: string) {
  fireEvent.change(step()!.querySelector('input')!, { target: { value: password } });
  fireEvent.submit(step()!);
}

beforeEach(() => {
  h.lang = 'en';
  h.save.mockReset();
  h.save.mockResolvedValue({ success: true, data: { user: h.user } });
  h.save.mockResolvedValueOnce({ success: false, error: { code: 'STEP_UP_REQUIRED' } });
  h.post.mockReset();
});
afterEach(cleanup);

describe.each([
  ['profile', ProfileClient],
  ['settings', SettingsClient],
])('%s page', (_name, Page) => {
  it('asks for the password, then saves the same number', async () => {
    h.post.mockResolvedValueOnce({ success: false, error: { code: 'STEP_UP_FAILED' } });
    h.post.mockResolvedValueOnce({ success: true });
    await saveNewNumber(Page);
    expect(h.save).toHaveBeenCalledTimes(1);

    confirmWith('wrong');
    expect((await screen.findByText(/did not match/)).getAttribute('role')).toBe('alert');
    expect(h.save).toHaveBeenCalledTimes(1);

    confirmWith('right');
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(2));
    expect(h.post).toHaveBeenLastCalledWith('/auth/passkeys/step-up', { password: 'right' });
    expect(h.save.mock.calls[1][0]).toMatchObject({ phone: '+201112223334' });
    await waitFor(() => expect(step()).toBeNull());
  });

  it.each([
    ['en', /Forgot your password/, /sign out, sign in with it again/],
    ['ar', /نسيت كلمة المرور/, /سجّل خروج وادخل بيه تاني/],
  ] as const)('%s: shows the ways out for a forgotten password', async (lang, reset, passkey) => {
    h.lang = lang;
    await saveNewNumber(Page);
    expect(screen.getByRole('link', { name: reset }).getAttribute('href')).toBe(
      `/${lang}/auth/forgot-password`
    );
    expect(screen.getByText(passkey)).toBeTruthy();
  });

  it('a check that could not run is not called a wrong password', async () => {
    h.post.mockResolvedValue({ success: false, error: { code: 'RATE_LIMITED' } });
    await saveNewNumber(Page);
    confirmWith('right');
    await screen.findByText(/could not check your password/);
    expect(screen.queryByText(/did not match/)).toBeNull();
  });

  const field = () => document.querySelector<HTMLInputElement>('input[type=tel]')!;
  const cancel = () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

  it.each([
    ['at once', null],
    ['after a wrong password', 'STEP_UP_FAILED'],
    ['after a lockout', 'ACCOUNT_LOCKED'],
  ])('cancel %s shows the stored number again and keeps a typed name', async (_when, code) => {
    await saveNewNumber(Page);
    fireEvent.change(screen.getByDisplayValue('A'), { target: { value: 'Nour' } });
    if (code) {
      h.post.mockResolvedValue({ success: false, error: { code } });
      confirmWith('x');
      await screen.findByRole('alert');
    }
    expect(field().value).toBe('+201112223334');
    cancel();
    expect(step()).toBeNull();
    expect(field().value).toBe(h.user.phone);
    expect(screen.getByDisplayValue('Nour')).toBeTruthy();
    expect(h.save).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['is refused', () => Promise.resolve({ success: false, error: { code: 'X', message: 'no' } })],
    ['breaks', () => Promise.reject(new Error('offline'))],
  ])(
    'a save that %s after the right password shows the stored number again',
    async (_how, answer) => {
      h.post.mockResolvedValue({ success: true });
      await saveNewNumber(Page);
      h.save.mockImplementationOnce(answer);
      confirmWith('right');
      await waitFor(() => expect(h.save).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(field().value).toBe(h.user.phone));
    }
  );

  it('no success message is on screen while the password is asked, not even an older one', async () => {
    const ok = /Profile (updated|saved)/;
    h.save.mockReset();
    h.save.mockResolvedValueOnce({ success: true, data: { user: h.user } });
    h.save.mockResolvedValueOnce({ success: false, error: { code: 'STEP_UP_REQUIRED' } });
    render(
      <ToastProvider>
        <Page />
      </ToastProvider>
    );
    await screen.findByDisplayValue(h.user.phone);
    fireEvent.submit(field().form!);
    await waitFor(() => expect(screen.queryAllByText(ok).length).toBeGreaterThan(0));
    fireEvent.change(field(), { target: { value: '' } });
    fireEvent.submit(field().form!);
    await waitFor(() => expect(step()).toBeTruthy());
    expect(screen.queryAllByText(ok)).toEqual([]);
  });

  it.each([
    ['en', /To change or remove your phone number/],
    ['ar', /عشان تغيّر رقم موبايلك أو تشيله/],
  ] as const)('%s: says that the phone number is the reason', async (lang, why) => {
    h.lang = lang;
    await saveNewNumber(Page);
    expect(step()!.textContent).toMatch(why);
  });
});

it('settings: after a confirmed change the field shows the number as it was stored', async () => {
  h.post.mockResolvedValue({ success: true });
  await saveNewNumber(SettingsClient);
  h.save.mockResolvedValueOnce({
    success: true,
    data: { user: { ...h.user, phone: '01112223334' } },
  });
  confirmWith('right');
  await screen.findByDisplayValue('01112223334');
});

it('the passkeys card keeps its own sentence: no phone number in it', async () => {
  const { default: PasskeysCard } = await vi.importActual<
    typeof import('../../components/PasskeysCard')
  >('../../components/PasskeysCard');
  vi.stubGlobal('PublicKeyCredential', function PublicKeyCredential() {});
  h.post.mockResolvedValue({ success: false, error: { code: 'STEP_UP_REQUIRED' } });
  render(
    <ToastProvider>
      <PasskeysCard />
    </ToastProvider>
  );
  fireEvent.click(await screen.findByRole('button', { name: /add/i }));
  await waitFor(() => expect(step()).toBeTruthy());
  expect(step()!.textContent).toContain('Type your password once to confirm it is you.');
  expect(step()!.textContent).not.toMatch(/phone number/);
  vi.unstubAllGlobals();
});
