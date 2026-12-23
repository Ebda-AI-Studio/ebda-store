// @vitest-environment jsdom
/**
 * Public signup page (SP5 task 2): client validation mirrors the API, the
 * request carries only what was entered, and the confirmation never says
 * whether the address already had an account.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiPost, apiGet, replace } = vi.hoisted(() => ({
  apiPost: vi.fn(),
  apiGet: vi.fn(),
  replace: vi.fn(),
}));
vi.mock('../../lib/api', async importActual => ({
  ...(await importActual<typeof import('../../lib/api')>()),
  apiPost,
  apiGet,
}));
const authRef = vi.hoisted(() => ({
  value: { isAuthenticated: false, isLoading: false } as {
    isAuthenticated: boolean;
    isLoading: boolean;
    user?: { platformAdmin?: boolean };
  },
}));
vi.mock('../../lib/auth', () => ({ useAuth: () => authRef.value }));
const localeRef = vi.hoisted(() => ({ value: 'en' }));
vi.mock('next-intl', () => ({ useLocale: () => localeRef.value }));
// One router object for every render, as Next gives: the redirect effect depends on it.
vi.mock('next/navigation', () => {
  const router = { replace };
  return { useRouter: () => router };
});
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('next/image', () => ({
  default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} />,
}));
vi.mock('@/i18n/useT', () => {
  const useT = (ns?: string) => (key: string, vars?: Record<string, unknown>) =>
    `${ns ? `${ns}.` : ''}${key}${vars ? `:${JSON.stringify(vars)}` : ''}`;
  return { useT };
});

import { EMAIL_CONFIRM_LINK_TIME } from '@ebda/shared';
import SignupPage from './page';

// What the page promises is computed from the constant, never typed here.
const PROMISED = JSON.stringify(EMAIL_CONFIRM_LINK_TIME).slice(1, -1);
import ar from '../../i18n/messages/ar.json';
import enMessages from '../../i18n/messages/en.json';

beforeEach(() => {
  apiGet.mockResolvedValue({ data: { token: 'tok-1' }, error: null });
});

afterEach(() => {
  localeRef.value = 'en';
  authRef.value = { isAuthenticated: false, isLoading: false };
  cleanup();
  vi.clearAllMocks();
});

function fill(values: Partial<Record<'name' | 'email' | 'phone' | 'password', string>>) {
  const map = {
    name: 'onboarding.signup.name',
    email: 'onboarding.signup.email',
    phone: 'onboarding.signup.phone',
    password: 'onboarding.signup.password',
  } as const;
  for (const [k, v] of Object.entries(values)) {
    fireEvent.change(screen.getByLabelText(map[k as keyof typeof map]), { target: { value: v } });
  }
}
const submit = (opts: { agree?: boolean } = {}) => {
  const box = screen.getByRole('checkbox') as HTMLInputElement;
  if ((opts.agree ?? true) && !box.checked) fireEvent.click(box);
  fireEvent.click(screen.getByRole('button', { name: 'onboarding.signup.submit' }));
};

const LEGAL_PATHS =
  /^https:\/\/ebda\.app(\/en)?\/(terms|privacy|merchant-agreement|acceptable-use|legal)\/$/;

describe('signup page', () => {
  it.each([
    ['a platform admin with the two-step grant', { platformAdmin: true }, '/'],
    ['anyone else signed in', {}, '/onboarding'],
  ])('sends %s to %s', async (_who, user, dest) => {
    authRef.value = { isAuthenticated: true, isLoading: false, user };
    render(<SignupPage />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith(dest));
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it('blocks submit until the policies are accepted, focuses the checkbox, and links all five documents', async () => {
    render(<SignupPage />);
    fill({ name: 'Mona', email: 'mona@x.com', phone: '01012345678', password: 'Str0ng!Passw0rd' });
    submit({ agree: false });
    expect(await screen.findByText('onboarding.signup.errors.legalRequired')).toBeTruthy();
    expect(apiPost).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('checkbox'));
    const hrefs = screen.getAllByRole('link').map(a => a.getAttribute('href'));
    expect(hrefs).toEqual(
      expect.arrayContaining([
        'https://ebda.app/en/terms/',
        'https://ebda.app/en/privacy/',
        'https://ebda.app/en/merchant-agreement/',
        'https://ebda.app/en/acceptable-use/',
        'https://ebda.app/en/legal/',
      ])
    );
    expect(screen.getByText('onboarding.signup.legal.docs.terms')).toBeTruthy();
    expect(screen.getByText('onboarding.signup.legal.docs.legal')).toBeTruthy();
  });

  it('links the Arabic documents with their short labels in the ar locale', () => {
    localeRef.value = 'ar';
    render(<SignupPage />);
    // Only the consent row's five documents (the footer row also links Terms and Privacy).
    const links = Array.from(
      screen.getByRole('checkbox').closest('label')!.querySelectorAll('a')
    ).filter(a => LEGAL_PATHS.test(a.getAttribute('href') ?? ''));
    expect(links.map(a => a.getAttribute('href'))).toEqual([
      'https://ebda.app/terms/',
      'https://ebda.app/privacy/',
      'https://ebda.app/merchant-agreement/',
      'https://ebda.app/acceptable-use/',
      'https://ebda.app/legal/',
    ]);
    // useT is mocked (keys); the Arabic strings themselves are pinned against ar.json (brief B1.6, glossary order).
    const labelKeys = links.map(a =>
      (a.textContent ?? '').replace(/\s*onboarding\.signup\.legal\.newTab$/, '').trim()
    );
    expect(labelKeys).toEqual([
      'onboarding.signup.legal.docs.terms',
      'onboarding.signup.legal.docs.privacy',
      'onboarding.signup.legal.docs.merchant',
      'onboarding.signup.legal.docs.acceptableUse',
      'onboarding.signup.legal.docs.legal',
    ]);
    expect(Object.values(ar.onboarding.signup.legal.docs)).toEqual([
      'شروط الخدمة',
      'الخصوصية',
      'اتفاقية التاجر',
      'الاستخدام المقبول',
      'الإشعار القانوني',
    ]);
  });

  it('blocks an empty mobile number before submitting', async () => {
    render(<SignupPage />);
    fill({ name: 'Mona', email: 'mona@x.com', phone: '', password: 'Str0ng!Passw0rd' });
    submit();
    expect(await screen.findByText('onboarding.signup.errors.phoneRequired')).toBeTruthy();
    expect(apiPost).not.toHaveBeenCalled();
    expect(screen.getByLabelText('onboarding.signup.phone').hasAttribute('required')).toBe(true);
  });
  it('validates before calling the API (weak password, bad phone, bad email)', async () => {
    render(<SignupPage />);
    fill({ name: 'Mona', email: 'nope', phone: '123', password: 'weak' });
    submit();
    expect(await screen.findByText('onboarding.signup.errors.emailInvalid')).toBeTruthy();
    // The weak password is shown by the live rows (UIUX B1.5), not by a sentence: unmet rows turn failed after submit.
    expect(
      document
        .querySelector('#signup-password-rules [data-rule="length"]')
        ?.getAttribute('data-state')
    ).toBe('failed');
    expect(screen.getByLabelText('onboarding.signup.password').getAttribute('aria-invalid')).toBe(
      'true'
    );
    expect(screen.getByText('onboarding.signup.errors.phoneInvalid')).toBeTruthy();
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('posts the signup and shows the same "check your email" screen regardless of the address', async () => {
    apiPost.mockResolvedValue({ data: { emailVerificationSent: true }, error: null });
    render(<SignupPage />);
    await act(async () => {}); // let the form-token fetch settle
    fill({
      name: ' Mona Hassan ',
      email: 'mona@x.com',
      phone: '01012345678',
      password: 'Str0ng!Passw0rd',
    });
    submit();
    expect(
      await screen.findByText(`onboarding.signup.sent.body:{"email":"mona@x.com",${PROMISED}}`)
    ).toBeTruthy();
    // Required phone is sent, name is trimmed.
    expect(apiPost).toHaveBeenCalledWith('/api/v1/auth/merchant/signup', {
      email: 'mona@x.com',
      password: 'Str0ng!Passw0rd',
      name: 'Mona Hassan',
      phone: '01012345678',
      language: 'en',
      // Abuse controls: the server-signed form token and an EMPTY honeypot.
      formToken: 'tok-1',
      company_site: '',
      acceptedLegal: true,
    });
  });

  it('sends a valid required phone as typed (the API normalises it)', async () => {
    apiPost.mockResolvedValue({ data: { emailVerificationSent: true }, error: null });
    render(<SignupPage />);
    fill({
      name: 'Mona',
      email: 'mona@x.com',
      phone: '010 1234 5678',
      password: 'Str0ng!Passw0rd',
    });
    submit();
    await waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(apiPost.mock.calls[0][1]).toMatchObject({ phone: '010 1234 5678' });
  });

  it('shows a rate-limit message on 429 and stays on the form', async () => {
    apiPost.mockResolvedValue({
      data: null,
      error: { code: 'RATE_LIMITED', message: 'x', status: 429 },
    });
    render(<SignupPage />);
    fill({ name: 'Mona', email: 'mona@x.com', phone: '01012345678', password: 'Str0ng!Passw0rd' });
    submit();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('onboarding.signup.errors.rateLimited')).toBeTruthy();
  });

  it('maps a disposable-domain refusal to the email field', async () => {
    apiPost.mockResolvedValue({
      data: null,
      error: { code: 'EMAIL_DOMAIN_NOT_ALLOWED', message: 'x', status: 400 },
    });
    render(<SignupPage />);
    fill({
      name: 'Mona',
      email: 'mona@mailinator.com',
      phone: '01012345678',
      password: 'Str0ng!Passw0rd',
    });
    submit();
    expect(await screen.findByText('onboarding.signup.errors.emailDisposable')).toBeTruthy();
  });

  it('maps an API VALIDATION_ERROR field to that field, not the generic line', async () => {
    apiPost.mockResolvedValue({
      data: null,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'x',
        status: 400,
        details: { phone: ['Invalid phone'] },
      },
    });
    render(<SignupPage />);
    fill({ name: 'Mona', email: 'mona@x.com', phone: '01012345678', password: 'Str0ng!Passw0rd' });
    submit();
    expect(await screen.findByText('onboarding.signup.errors.phoneInvalid')).toBeTruthy();
    expect(screen.queryByText('onboarding.signup.errors.generic')).toBeNull();
  });

  it('refetches the form token after a too-fast / expired refusal', async () => {
    apiPost.mockResolvedValue({
      data: null,
      error: { code: 'SIGNUP_TOO_FAST', message: 'x', status: 400 },
    });
    render(<SignupPage />);
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(1));
    fill({ name: 'Mona', email: 'mona@x.com', phone: '01012345678', password: 'Str0ng!Passw0rd' });
    submit();
    expect(await screen.findByText('onboarding.signup.errors.tooFast')).toBeTruthy();
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2));
  });

  it('resend goes to the generic resend endpoint', async () => {
    apiPost.mockResolvedValue({ data: { emailVerificationSent: true }, error: null });
    render(<SignupPage />);
    fill({ name: 'Mona', email: 'mona@x.com', phone: '01012345678', password: 'Str0ng!Passw0rd' });
    submit();
    fireEvent.click(await screen.findByRole('button', { name: 'onboarding.signup.sent.resend' }));
    await waitFor(() =>
      expect(apiPost).toHaveBeenLastCalledWith('/api/v1/auth/merchant/resend-verification', {
        email: 'mona@x.com',
      })
    );
  });
});

it('reports a failed resend without a success message', async () => {
  apiPost.mockResolvedValueOnce({ data: { emailVerificationSent: true }, error: null });
  apiPost.mockResolvedValueOnce({ data: null, error: { status: 503, code: 'UNAVAILABLE' } });
  render(<SignupPage />);
  fill({ name: 'Mona', email: 'mona@x.com', phone: '01012345678', password: 'Str0ng!Passw0rd' });
  submit();
  fireEvent.click(await screen.findByRole('button', { name: 'onboarding.signup.sent.resend' }));
  expect(await screen.findByRole('alert')).toHaveProperty(
    'textContent',
    'onboarding.signup.errors.generic'
  );
  expect(screen.queryByText('onboarding.signup.sent.resent')).toBeNull();
});

it('the "check your email" step names the password and the spam folder, and confirms a resend', async () => {
  apiPost.mockResolvedValue({ data: { emailVerificationSent: true }, error: null });
  render(<SignupPage />);
  fill({ name: 'Mona', email: 'mona@x.com', phone: '01012345678', password: 'Str0ng!Passw0rd' });
  submit();
  expect(await screen.findByText('onboarding.signup.sent.password')).toBeTruthy();
  expect(screen.getByText('onboarding.signup.sent.spam')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'onboarding.signup.sent.resend' }));
  expect(await screen.findByText(`onboarding.signup.sent.resent:{${PROMISED}}`)).toBeTruthy();
});

describe('signup plan hand-off from the marketing site', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    // This jsdom origin has no localStorage; a Map-backed stand-in.
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
      },
    });
  });
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('keeps a valid ?plan&interval for onboarding and shows it back', async () => {
    window.history.replaceState(null, '', '/signup?plan=business&interval=year');
    render(<SignupPage />);
    const chip = await screen.findByTestId('selected-plan');
    expect(chip.textContent).toBe(
      'onboarding.signup.plan.chip:{"plan":"Business","interval":"onboarding.signup.plan.yearly","trialPlan":"Growth"}'
    );
    expect(JSON.parse(window.localStorage.getItem('ebda.signup.plan')!)).toEqual({
      planCode: 'business',
      interval: 'yearly',
    });
  });

  it('defaults a missing interval to monthly', async () => {
    window.history.replaceState(null, '', '/signup?plan=basic');
    render(<SignupPage />);
    await screen.findByTestId('selected-plan');
    expect(JSON.parse(window.localStorage.getItem('ebda.signup.plan')!)).toEqual({
      planCode: 'basic',
      interval: 'monthly',
    });
  });

  it('ignores an unknown plan: no chip, nothing stored', async () => {
    window.history.replaceState(null, '', '/signup?plan=enterprise&interval=year');
    render(<SignupPage />);
    await act(async () => {});
    expect(screen.queryByTestId('selected-plan')).toBeNull();
    expect(window.localStorage.getItem('ebda.signup.plan')).toBeNull();
  });
});

describe('signup consent row + honeypot (UIUX B1.6)', () => {
  it('the whole row is one 44px label; unticked on submit shows the error under it and marks the box invalid', async () => {
    render(<SignupPage />);
    const box = screen.getByRole('checkbox');
    const label = box.closest('label')!;
    expect(label.className).toContain('min-h-11');
    expect(label.getAttribute('for')).toBe('signup-legal');
    fill({ name: 'Mona', email: 'mona@x.com', phone: '01012345678', password: 'Str0ng!Passw0rd' });
    submit({ agree: false });
    const err = await screen.findByText('onboarding.signup.errors.legalRequired');
    expect(err.getAttribute('role')).toBe('alert');
    expect(box.getAttribute('aria-invalid')).toBe('true');
    expect(box.getAttribute('aria-describedby')).toBe(err.id);
    expect(label.nextElementSibling).toBe(err);
  });

  it('the honeypot is not exposed to assistive tech (wrapper and input aria-hidden, not focusable)', () => {
    render(<SignupPage />);
    const trap = document.getElementById('signup-company-site')!;
    expect(trap.getAttribute('aria-hidden')).toBe('true');
    expect(trap.getAttribute('tabindex')).toBe('-1');
    expect(trap.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(screen.queryByRole('textbox', { name: 'onboarding.signup.companyWebsite' })).toBeNull();
  });

  it('uses the AuthShell with the three sign-up steps in the night panel', () => {
    render(<SignupPage />);
    expect(document.querySelector('[data-testid="auth-shell"]')).not.toBeNull();
    expect(document.querySelectorAll('[data-testid="nile-side-panel"] li')).toHaveLength(3);
  });
});

describe('signup page copy (row 3428)', () => {
  it('the phone hint never promises the number stays hidden', () => {
    const en = JSON.parse(JSON.stringify(enMessages)).onboarding.signup;
    const arS = ar.onboarding.signup;
    // setup fills the shop's public contact number with the sign-up number, so no privacy promise here
    expect(en.phoneHelp).toContain('you choose the number shoppers see');
    expect(arS.phoneHelp).toContain('هتختار الرقم اللي يظهر للعملاء');
    expect(en.phoneHelp).not.toMatch(/private|never see/i);
    expect(arS.phoneHelp).not.toContain('خاص');
  });
});
