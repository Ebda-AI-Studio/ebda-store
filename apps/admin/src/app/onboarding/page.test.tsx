// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const replace = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => ({
  value: {
    user: { role: 'super_admin', email: 'a@b.test' } as {
      role: string;
      email: string;
      platformAdmin?: boolean;
    },
    logout: vi.fn(),
    isAuthenticated: true,
  },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));
vi.mock('@/lib/auth', () => ({ useAuth: () => auth.value }));
vi.mock('@/i18n/useT', () => ({ useT: (ns?: string) => (k: string) => `${ns}.${k}` }));
vi.mock('../../components/onboarding/PublicShell', () => ({
  PublicShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('./_components/OnboardingFlow', () => ({
  OnboardingFlow: () => <div data-testid="wizard" />,
}));

import OnboardingPage from './page';

afterEach(() => {
  cleanup();
  auth.value.logout.mockClear();
  replace.mockClear();
  auth.value.user = { role: 'super_admin', email: 'a@b.test' };
});

describe('/onboarding for a platform admin', () => {
  it('shows the two-step sign-in prompt, never the store wizard, and both buttons log out', () => {
    render(<OnboardingPage />);
    expect(screen.queryByTestId('wizard')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.platformAdmin.signInAgain' }));
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.platformAdmin.signOut' }));
    expect(auth.value.logout).toHaveBeenCalledTimes(2);
    expect(replace).not.toHaveBeenCalled();
  });
  it('with the two-step grant goes to the admin home and never sees the prompt', () => {
    auth.value.user = { role: 'super_admin', email: 'a@b.test', platformAdmin: true };
    render(<OnboardingPage />);
    expect(replace).toHaveBeenCalledWith('/');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByTestId('wizard')).toBeNull();
  });
  it('a merchant still gets the wizard', () => {
    auth.value.user = { role: 'store_admin', email: 'm@b.test' };
    render(<OnboardingPage />);
    expect(screen.getByTestId('wizard')).toBeTruthy();
    expect(replace).not.toHaveBeenCalled();
  });
});
