// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import ar from '../../apps/admin/src/i18n/messages/ar.json';

const ctx = vi.hoisted(() => ({ plan: 'free' }));
vi.mock('next-intl', () => ({
  useLocale: () => 'ar',
  useTranslations:
    (ns: string) =>
    (key: string, values: Record<string, string> = {}) =>
      Object.entries(values).reduce(
        (text, [k, v]) => text.replaceAll(`{${k}}`, v),
        (ar as unknown as Record<string, Record<string, string>>)[ns]?.[key] ?? key
      ),
}));
vi.mock('../../apps/admin/src/components/ui/Button', () => ({
  Button: ({ children }: { children: React.ReactNode }) => <button>{children}</button>,
}));
vi.mock('../../apps/admin/src/lib/auth', () => ({ useAuth: () => ({ user: { role: 'owner' } }) }));
vi.mock('../../apps/admin/src/components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../apps/admin/src/hooks/useCurrentStore', () => ({
  useCurrentStore: () => ({ store: { plan: ctx.plan } }),
}));
import { FeatureUpgradeGate } from '../../apps/admin/src/components/FeatureUpgradeGate';

afterEach(cleanup);

/** The mail the card's contact button opens, decoded. */
const mail = (plan: string, featureKey = 'seo') => {
  ctx.plan = plan;
  // the default key is in a sold plan and is not sold as an add-on: the card keeps the contact link (an add-on shows the buy path)
  render(<FeatureUpgradeGate featureKey={featureKey} storeId="s1" />);
  return decodeURIComponent(document.querySelector('a[href^="mailto:"]')!.getAttribute('href')!);
};

// Row 4151
describe('the contact mail on a locked feature card', () => {
  it('a Business store asks to switch the feature on, never to upgrade, in Arabic', () => {
    const href = mail('enterprise');
    expect(href).toContain('s1');
    expect(href).toContain('شغّلوا');
    expect(href).not.toMatch(/upgrade|أرقّي|ترقية/i);
  });
  it('a smaller plan asks for the upgrade, in Arabic', () => {
    const href = mail('free');
    expect(href).toContain('رقّوا');
    expect(href).not.toContain('upgrade my store');
  });
  it('a feature no sold plan has is asked to be switched on, never an upgrade', () => {
    const href = mail('free', 'platform.not-in-any-sold-plan');
    expect(href).toContain('شغّلوا');
    expect(href).not.toMatch(/رقّوا|ترقية/);
  });
});
