// @vitest-environment jsdom
/** Billing is the owner's (the API refuses staff), so a locked page offers a staff member no price and no buy button. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const who = vi.hoisted(() => ({ role: 'staff' }));
vi.mock('next-intl', () => ({ useTranslations: () => (k: string) => k, useLocale: () => 'en' }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('./AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('../lib/auth', () => ({ useAuth: () => ({ user: { role: who.role } }) }));
vi.mock('../hooks/useCurrentStore', () => ({ useCurrentStore: () => ({ store: null }) }));
vi.mock('../lib/api', () => ({ apiGet: vi.fn(async () => ({})) }));

import { FeatureUpgradeGate } from './FeatureUpgradeGate';

afterEach(cleanup);

const billingLinks = () =>
  [...document.querySelectorAll('a')].filter(a => a.getAttribute('href')?.includes('/billing'));

describe('FeatureUpgradeGate by role', () => {
  it('staff: told to ask the owner, offered nothing to buy', () => {
    who.role = 'staff';
    render(<FeatureUpgradeGate featureKey="loyalty" storeId="s" />);
    expect(screen.getByTestId('ask-owner')).toBeTruthy();
    expect(billingLinks()).toEqual([]);
  });
  it('owner: keeps the way to the billing page', () => {
    who.role = 'store_admin';
    render(<FeatureUpgradeGate featureKey="loyalty" storeId="s" />);
    expect(screen.queryByTestId('ask-owner')).toBeNull();
    expect(billingLinks().length).toBeGreaterThan(0);
  });
});
