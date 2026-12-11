// @vitest-environment jsdom
/**
 * Navigation that is NOT an <a> click must still ask before dropping a dirty form: the command palette and the
 * language switch (sign-out is in lib/__tests__/auth-logout-unsaved-guard.test.tsx).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  useParams: () => ({ id: 'store-1' }),
}));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));
vi.mock('../../lib/api', () => ({ apiGet: vi.fn(async () => ({ data: null })) }));
const requestConfirm = vi.fn();
vi.mock('@/hooks/useConfirm', () => ({ requestConfirm: (o: unknown) => requestConfirm(o) }));
const persistLocale = vi.fn();
vi.mock('@/i18n/locale-storage', () => ({
  persistLocale: (l: string) => persistLocale(l),
  restorableLocale: () => null,
}));

import { CommandPalette } from '../CommandPalette';
import AdminLanguageSwitcher from '../AdminLanguageSwitcher';
import { registerUnsavedGuard } from '@/hooks/unsaved-navigation';

const copy = { object: 'Leave this page?', consequence: 'unsaved', confirmLabel: 'Leave' };
const items = [{ name: 'Shipping', href: '/stores/store-1/shipping', group: 'Settings' }];
let unregister: (() => void) | null = null;
const flush = () => new Promise(r => setTimeout(r, 0));

function openPalette() {
  render(<CommandPalette items={items} />);
  act(() => {
    window.dispatchEvent(new Event('force:open-search'));
  });
}

beforeEach(() => {
  push.mockReset();
  requestConfirm.mockReset();
  persistLocale.mockReset();
});
afterEach(() => {
  unregister?.();
  unregister = null;
  cleanup();
});

describe('command palette with a dirty form', () => {
  it('asks first and does NOT navigate when the merchant stays', async () => {
    unregister = registerUnsavedGuard(() => copy);
    requestConfirm.mockResolvedValue(false);
    openPalette();
    fireEvent.click(screen.getByText('Shipping'));
    await flush();
    expect(requestConfirm).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
  });

  it('navigates after the merchant confirms leaving', async () => {
    unregister = registerUnsavedGuard(() => copy);
    requestConfirm.mockResolvedValue(true);
    openPalette();
    fireEvent.click(screen.getByText('Shipping'));
    await flush();
    expect(push).toHaveBeenCalledWith('/stores/store-1/shipping');
  });

  it('navigates at once, with no dialog, when nothing is dirty', async () => {
    openPalette();
    fireEvent.click(screen.getByText('Shipping'));
    await flush();
    expect(requestConfirm).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith('/stores/store-1/shipping');
  });
});

describe('language switch with a dirty form', () => {
  it('asks first and changes nothing (no cookie written) when the merchant stays', async () => {
    unregister = registerUnsavedGuard(() => copy);
    requestConfirm.mockResolvedValue(false);
    render(<AdminLanguageSwitcher />);
    fireEvent.click(screen.getByRole('button'));
    await flush();
    expect(requestConfirm).toHaveBeenCalledTimes(1);
    expect(persistLocale).not.toHaveBeenCalled();
  });

  it('saves the language and reloads after the merchant confirms', async () => {
    unregister = registerUnsavedGuard(() => copy);
    requestConfirm.mockResolvedValue(true);
    const reload = vi.fn();
    const real = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...real, reload, href: real.href },
    });
    try {
      render(<AdminLanguageSwitcher />);
      fireEvent.click(screen.getByRole('button'));
      await flush();
      await flush();
      expect(persistLocale).toHaveBeenCalledWith('ar');
      expect(reload).toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: real });
    }
  });
});
