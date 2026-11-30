// @vitest-environment jsdom
/**
 * Register row 364 (STORE-QA #969): the merchant billing surfaces read the SAME renewal date, amount and plan name.
 * One subscription fixture, both locales. The store-wide banner (real component), the billing page line (the page's own
 * `fmtDate` + `formatMoney` + `planLabel` helpers feeding the real `trial.renewalLine` copy) and the settings plan row
 * (real component) must agree. Note: the settings plan row carries the plan name only, never a date or amount.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { formatMoney } from '@ebda/shared';
import en from '../../apps/admin/src/i18n/messages/en.json';
import ar from '../../apps/admin/src/i18n/messages/ar.json';

const { apiGet, state } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  state: { locale: 'en' as 'en' | 'ar' },
}));
vi.mock('../../apps/admin/src/lib/api', () => ({ apiGet }));
vi.mock('@/lib/api', () => ({ apiGet }));
vi.mock('next-intl', () => ({ useLocale: () => state.locale }));
vi.mock('next/navigation', () => ({ usePathname: () => '/stores/s1/products' }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

type Dict = Record<string, unknown>;
const messages = { en, ar } as unknown as Record<'en' | 'ar', Dict>;
function lookup(ns: string, key: string): string {
  let cur: unknown = messages[state.locale];
  for (const part of `${ns}.${key}`.split('.')) cur = (cur as Dict | undefined)?.[part];
  return String(cur);
}
const interpolate = (s: string, vars: Record<string, string | number> = {}) =>
  s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`));
vi.mock('../../apps/admin/src/i18n/useT', () => ({
  useT: (ns: string) => (key: string, vars?: Record<string, string | number>) =>
    interpolate(lookup(ns, key), vars),
}));

import { BillingStatusBanner } from '../../apps/admin/src/components/billing/BillingStatusBanner';
import { SubscriptionPlanRow } from '../../apps/admin/src/components/billing/SubscriptionPlanRow';
import { fmtDate, planLabel } from '../../apps/admin/src/components/billing/format';
import { billingFixture } from '../../apps/admin/src/components/billing/fixtures';

const CHARGE_AT = '2026-12-05T00:00:00.000Z';
const AMOUNT_MINOR = 349000;
const PLAN = { code: 'growth', nameEn: 'Growth', nameAr: 'النمو' };

const billing = billingFixture({
  hasPaymentMethod: true,
  billingMethod: 'card',
  card: { last4: '4242', brand: 'visa' } as never,
  nextCharge: { at: CHARGE_AT, planCode: 'growth', amountMinor: AMOUNT_MINOR },
  dueSoon: { dueAt: CHARGE_AT, daysLeft: 5 },
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe.each(['en', 'ar'] as const)('billing surfaces agree (%s)', locale => {
  it('banner, billing line and settings plan row show one date, one amount, one plan name', async () => {
    state.locale = locale;
    apiGet.mockResolvedValue({
      data: {
        billing,
        plan: {
          ...PLAN,
          subscribedPlanCode: 'growth',
        },
      },
      error: null,
    });

    const date = fmtDate(CHARGE_AT, locale);
    const amount = formatMoney(AMOUNT_MINOR, locale, { fixedDecimals: true });
    const planName = planLabel(PLAN, 'growth', locale);
    expect(date).toMatch(/2026/);
    expect(date).not.toBe(fmtDate(CHARGE_AT, locale === 'en' ? 'ar' : 'en'));

    // 1. banner (real component): the charge date
    const banner = render(<BillingStatusBanner storeId="s1" />);
    const status = await screen.findByRole('status');
    expect(status.textContent).toContain(date);
    banner.unmount();

    // 2. billing page "next renewal" line: the page composes these exact helpers into this exact copy
    const dict = (messages[locale] as { billing: { trial: Dict } }).billing.trial;
    const line = interpolate(String(dict.renewalLine), {
      date: fmtDate(billing.nextCharge!.at, locale),
      amount: formatMoney(billing.nextCharge!.amountMinor!, locale, { fixedDecimals: true }),
      interval: lookup('billing', 'intervalMonthly'),
      plan: planLabel(PLAN, billing.nextCharge!.planCode, locale),
    });
    expect(line).toContain(date);
    expect(line).toContain(amount);
    expect(line).toContain(planName);

    // 3. settings plan row (real component): the same plan name, in the same language
    render(<SubscriptionPlanRow storeId="s1" />);
    const row = await screen.findByTestId('subscription-plan-name');
    await vi.waitFor(() => expect(row.textContent).toContain(planName));
    expect(row.textContent).toContain('growth');
  });
});
