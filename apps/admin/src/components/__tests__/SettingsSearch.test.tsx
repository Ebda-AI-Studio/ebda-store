// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const push = vi.fn();
let role = 'store_admin';
let enabled: (k: string) => boolean = () => true;
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  useParams: () => ({ id: 'store-1' }),
}));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ user: { role } }) }));
vi.mock('../../hooks/useFeatures', () => ({
  useFeatures: () => ({ isEnabled: (k: string) => enabled(k), isLoading: false }),
}));

import { SettingsSearch } from '../SettingsSearch';

beforeEach(() => {
  push.mockReset();
  role = 'store_admin';
  enabled = () => true;
});
afterEach(cleanup);

const search = (q: string) => {
  render(<SettingsSearch />);
  const input = screen.getByRole('searchbox');
  fireEvent.change(input, { target: { value: q } });
  return input;
};

describe('Settings search box (E23)', () => {
  it('finds ANY admin page, not only the cards on the settings page', () => {
    search('purchase orders');
    expect(screen.getByRole('option', { name: /Purchase Orders/ })).toBeTruthy();
  });

  it('finds an individual setting by an Arabic query and opens it at the control', () => {
    const input = search('ايام بدون توصيل');
    const option = screen.getAllByRole('option')[0];
    expect(option.textContent).toContain('Days with no delivery');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(push).toHaveBeenCalledWith('/stores/store-1/delivery?setting=delivery.off-days');
  });

  // Opens every logo-related result and returns where each one goes, so entries that share a label
  // (the owner's Branding "Logo size" and the editor's own) are told apart by their target.
  const logoOptions = () =>
    screen.queryAllByRole('option', { name: /Logo size|Logo position|Footer logo/ });
  const logoTargets = (): { name: string; href: string }[] => {
    // choosing a result closes the list, so re-run the search for every result
    const count = logoOptions().length;
    const out: { name: string; href: string }[] = [];
    for (let i = 0; i < count; i++) {
      cleanup();
      search('logo');
      const option = logoOptions()[i];
      push.mockClear();
      fireEvent.mouseDown(option);
      out.push({ name: option.textContent ?? '', href: String(push.mock.calls[0]?.[0]) });
    }
    return out;
  };

  it('staff do not see owner-only settings', () => {
    // the owner finds the Branding logo settings by "logo" (so the assertion below can fail)
    search('logo');
    expect(
      logoTargets().some(
        t => /Logo size/.test(t.name) && t.href.includes('setting=branding.logo-size')
      )
    ).toBe(true);
    cleanup();
    role = 'staff';
    search('logo');
    const staff = logoTargets();
    // no staff result comes from the owner-only Branding page, and "Footer logo" is absent
    expect(staff.filter(t => t.href.includes('/branding'))).toEqual([]);
    expect(staff.filter(t => /Footer logo/.test(t.name))).toEqual([]);
    // exactly the editor's own "Logo size" and "Logo position"
    const fields = staff.map(t => /field=([^&]+)/.exec(t.href)?.[1]).sort();
    expect(fields).toEqual(['builder.header-logo', 'builder.header-logo-size']);
  });

  it('a feature the store lacks is not offered', () => {
    enabled = k => k !== 'pwa';
    search('app name');
    expect(screen.queryByRole('option', { name: /App Name/ })).toBeNull();
  });
});
