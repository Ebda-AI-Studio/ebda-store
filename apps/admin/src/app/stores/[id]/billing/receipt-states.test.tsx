// @vitest-environment jsdom
/**
 * RECEIPT-KEEPS-SHOP-OPEN-1: what a merchant reads on the billing page while a receipt waits and after we rejected one. Rendered
 * with the REAL Arabic and English texts: the page must say one thing, and never ask for money we are already checking.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import ar from '../../../../i18n/messages/ar.json';
import en from '../../../../i18n/messages/en.json';

const { apiGet, confirm, ui } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  confirm: vi.fn(async (_: { consequence: string }) => false),
  ui: { locale: 'en' as 'en' | 'ar', messages: {} as Record<string, unknown> },
}));
// As in page.test.tsx: the trial-end text is read from its source, never from a built dist/.
vi.mock('@ebda/shared', async importOriginal => ({
  ...(await importOriginal<object>()),
  ...(await import('../../../../../../../packages/shared/src/trial-end')),
}));
vi.mock('@/hooks/useConfirm', () => ({ useConfirm: () => confirm }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'store-1' }) }));
vi.mock('next-intl', () => ({ useLocale: () => ui.locale }));
vi.mock('../../../../lib/api', () => ({
  apiGet,
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  apiFetch: vi.fn(),
}));
vi.mock('../../../../lib/auth', () => ({ useAuth: () => ({ user: { role: 'store_admin' } }) }));
vi.mock('../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock('../../../../i18n/useT', () => {
  const cache = new Map<string, unknown>();
  return {
    useT: (ns: string) => {
      const id = `${ui.locale}:${ns}`;
      if (!cache.has(id)) {
        const messages = ui.messages;
        cache.set(id, (key: string, vars: Record<string, unknown> = {}) => {
          const text = `${ns}.${key}`
            .split('.')
            .reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], messages);
          return String(text ?? key).replace(/\{(\w+)\}/g, (m, v) => String(vars[v] ?? m));
        });
      }
      return cache.get(id);
    },
  };
});
vi.mock('@ebda/ui', () => ({
  Badge: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  Button: (p: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...p} />,
  Select: ({ label }: { label: string }) => <select aria-label={label} />,
  Input: ({ label }: { label?: string }) => <input aria-label={label} />,
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

import StoreBillingPage from './page';
import { billingFixture } from '../../../../components/billing/fixtures';
import type { BillingInfo } from '../../../../components/billing/types';

const DUE = '2026-12-06T09:00:00.000Z';
const OPEN_UNTIL = '2030-12-14T09:00:00.000Z';
const growth = {
  code: 'growth',
  nameEn: 'Growth',
  nameAr: 'النمو',
  priceMonthlyMinor: 99900,
  priceYearlyMinor: 999000,
  limits: {
    maxProducts: 500,
    maxStaff: 5,
    maxOrdersPerMonth: 1000,
    maxStorageMb: 5000,
    maxStores: 1,
    platformFeeBps: 0,
    codPlatformFeeBps: 0,
    analyticsTier: 'basic',
    supportTier: 'email',
  },
};

/** An overdue InstaPay store (or one with the given status and cancellation), as the API describes it, in one receipt state. */
async function open(
  locale: 'en' | 'ar',
  receiptReview: NonNullable<BillingInfo['receiptReview']>,
  status = 'past_due',
  ends = DUE
): Promise<string> {
  const canceled = !!receiptReview.cancelAt;
  const closed = status === 'canceled';
  ui.locale = locale;
  ui.messages = locale === 'ar' ? ar : en;
  const summary = {
    plan: { ...growth, subscribedPlanCode: 'growth' },
    subscription: {
      status,
      currentPeriodEnd: ends,
      trialEndsAt: null,
      cancelAtPeriodEnd: canceled,
    },
    limits: growth.limits,
    usage: { maxStorageMb: null },
    ordersOverLimitMonth: null,
    storeStatus: 'active',
    availablePlans: [
      growth,
      { ...growth, code: 'business', nameEn: 'Business', nameAr: 'الأعمال' },
    ],
    billing: billingFixture({
      pendingPlanCode: null,
      trialEndsAt: null,
      cardBilling: false,
      trialCardMode: null,
      billingMethod: 'instapay',
      nextCharge: canceled || closed ? null : { at: DUE, planCode: 'growth', amountMinor: 99900 },
      instapay: {
        available: true,
        handle: 'ebda@instapay',
        reference: 'EB-1',
        amountMinor: 99900,
        pendingClaims: 1,
      },
      overdue: status === 'past_due',
      suspendAt: receiptReview.keepsOpen || canceled || closed ? null : OPEN_UNTIL,
      receiptReview,
    }),
  };
  apiGet.mockImplementation(async (url: string) => ({
    data: url.endsWith('/invoices')
      ? { charges: [] }
      : url.endsWith('/payment-claims')
        ? { claims: [] }
        : summary,
    error: null,
  }));
  render(<StoreBillingPage />);
  await screen.findByRole('heading', { name: locale === 'ar' ? 'النمو' : 'Growth', level: 2 });
  return screen.getByRole('main').textContent ?? '';
}

const receipt = { amountMinor: 99900, sentAt: '2026-12-07T09:00:00.000Z' };
const waiting = { waiting: true, keepsOpen: true, receipt, rejected: null };
const rejected = (last: boolean, again = false) => ({
  waiting: again,
  keepsOpen: false,
  receipt: again ? receipt : null,
  rejected: { note: 'The amount is missing.', last },
});
const LATER = '2030-12-20T09:00:00.000Z';
const receiptThenCancel = { ...waiting, cancelAt: DUE, goesOn: false };
const cancelThenReceipt = { ...waiting, cancelAt: LATER, goesOn: true };
const closedWaiting = { ...waiting, keepsOpen: false, opensAgain: true };
const low = { ...receipt, amountMinor: 50000, dueMinor: 99900 };
const buttons = (locale: 'en' | 'ar') => {
  const t = (locale === 'ar' ? ar : en).billing;
  return [t.resumePlan, t.cancelPlan].map(name => !!screen.queryByRole('button', { name }));
};
/** No state may name a free plan, the past due date, or the "pay to keep" line. */
const NEVER = {
  en: [/\bfree\b/i, /6 December/, /Pay to keep/, /due by/],
  ar: [/مجاني/, /6 ديسمبر/, /ادفع عشان/, /مستحق/],
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('billing page: one true state for a receipt', () => {
  it.each(['en', 'ar'] as const)('%s: no state contradicts itself', async locale => {
    for (const state of [waiting, rejected(false), rejected(true), rejected(true, true)]) {
      const text = await open(locale, state);
      for (const never of NEVER[locale]) expect(text).not.toMatch(never);
      cleanup();
    }
  });

  it('waiting: received, being checked, stays open, nothing to pay; no transfer details, a small way to send again', async () => {
    const text = await open('en', waiting);
    const notice = within(screen.getByRole('status'));
    expect(notice.getByText(/Your store stays open until we answer/)).toBeTruthy();
    expect(notice.getByText(/999\.00.*7 December 2026.*nothing more to pay now/)).toBeTruthy();
    expect(notice.getByRole('link', { name: /ahlan@ebda\.app/ })).toBeTruthy();
    expect(text).not.toContain('ebda@instapay');
    expect(text).not.toContain(en.billing.status.past_due);
    expect(screen.getByText(en.billing.notice.receiptStatus)).toBeTruthy();
    const again = screen.getByText(en.billing.notice.receiptAnotherPhoto);
    expect(again.closest('details')!.open).toBe(false);
    for (const b of screen.getAllByRole('button', { name: en.billing.chooseThisPlan }))
      expect((b as HTMLButtonElement).disabled).toBe(true);
  });

  it('rejected: why, until when the store stays open, how to send again, with the transfer details', async () => {
    const text = await open('en', rejected(false));
    const notice = screen.getByRole('alert').textContent;
    expect(notice).toContain('Your store stays open until 14 December 2030');
    expect(notice).toContain('Reason: The amount is missing. Upload the right receipt below');
    expect(notice).not.toContain('does not delay');
    expect(text).toContain('ebda@instapay');
  });

  it('second rejection: also that a further receipt does not delay the pause, before and after it is sent', async () => {
    await open('en', rejected(true));
    expect(screen.getByRole('alert').textContent).toMatch(
      /second receipt.*does not delay the pause/
    );
    cleanup();
    const text = await open('en', rejected(true, true));
    expect(screen.getByRole('alert').textContent).toMatch(
      /checking the new receipt.*does not delay the pause/
    );
    expect(text).not.toContain('ebda@instapay'); // no second transfer while we check this one
  });

  it.each([
    [
      'en',
      /Your store stays open, and your cancellation waits for our answer/,
      /999\.00.*nothing more to pay now\. If we confirm it, your plan runs to the end of the period you paid for, then ends\. If we cannot accept it, your plan ends at once\./,
    ],
    [
      'ar',
      /متجرك هيفضل مفتوح، وإلغاء الباقة مستني ردنا/,
      /مفيش حاجة تانية تدفعها دلوقتي\. لو أكدنا الدفع، باقتك هتكمل لآخر الفترة اللي دفعتها، وبعدها تخلص\. لو مقدرناش نقبل الإيصال، باقتك هتخلص على طول\./,
    ],
  ] as const)(
    '%s: receipt, then cancelled: the cancellation waits, and only "keep" is offered',
    async (locale, title, body) => {
      const text = await open(locale, receiptThenCancel);
      expect(screen.getByRole('status').textContent).toMatch(title);
      expect(screen.getByRole('status').textContent).toMatch(body);
      for (const never of NEVER[locale]) expect(text).not.toMatch(never);
      expect(buttons(locale)).toEqual([true, false]);
      // another receipt sent now would turn the cancellation around: said beside the form
      const hint = (locale === 'ar' ? ar : en).billing.notice.canceledPayHint;
      expect(screen.getByTestId('canceled-pay-hint').textContent).toBe(hint);
    }
  );

  it.each([
    [
      'en',
      /your plan goes on if we confirm it/,
      /your cancellation is removed\. If we cannot accept it, your plan ends on 20 December 2030\./,
    ],
    [
      'ar',
      /وباقتك هتكمل لو أكدنا الدفع/,
      /إلغاء الباقة هيتشال\. لو مقدرناش نقبل الإيصال، باقتك هتخلص يوم 20 ديسمبر 2030\./,
    ],
  ] as const)(
    '%s: cancelled, then a receipt: the plan goes on, and "cancel" can be pressed again',
    async (locale, title, body) => {
      const text = await open(locale, cancelThenReceipt, 'active', LATER);
      expect(screen.getByRole('status').textContent).toMatch(title);
      expect(screen.getByRole('status').textContent).toMatch(body);
      for (const never of NEVER[locale]) expect(text).not.toMatch(never);
      expect(buttons(locale)).toEqual([true, true]);
      expect(screen.queryByTestId('canceled-pay-hint')).toBeNull();
    }
  );

  it.each([
    ['en', /not taking new orders until we confirm it/, /stays open|Choose a plan and pay/],
    ['ar', /متجرك مش بيستقبل طلبات جديدة لحد ما نأكد الدفع/, /هيفضل مفتوح|اختار باقة وادفع/],
  ] as const)(
    '%s: a closed store with a waiting receipt never reads open, and is not asked to pay again',
    async (locale, says, never) => {
      const text = await open(locale, closedWaiting, 'canceled');
      expect(screen.getByRole('status').textContent).toMatch(says);
      expect(text).not.toMatch(never);
      expect(text).not.toContain('ebda@instapay');
      expect(
        screen.getByText((locale === 'ar' ? ar : en).billing.notice.receiptStatus)
      ).toBeTruthy();
      expect(buttons(locale)).toEqual([false, false]);
    }
  );

  it.each([
    [
      'en',
      /You cancelled your plan, so it ends on 20 December 2030/,
      /Reason: The amount is missing\. If you want to stay/,
    ],
    [
      'ar',
      /إنت لغيت باقتك، فهتخلص يوم 20 ديسمبر 2030/,
      /السبب: The amount is missing\. لو عايز تكمل معانا/,
    ],
  ] as const)(
    '%s: rejected after a cancellation: when the plan ends, and both ways to stay',
    async (locale, title, body) => {
      const text = await open(locale, { ...rejected(false), cancelAt: LATER }, 'active', LATER);
      expect(screen.getByRole('status').textContent).toMatch(title);
      expect(screen.getByRole('status').textContent).toMatch(body);
      expect(text).toContain('ebda@instapay');
      expect(screen.getByTestId('canceled-pay-hint')).toBeTruthy();
      expect(buttons(locale)).toEqual([true, false]);
    }
  );

  it.each([
    ['en', /500\.00.*but your plan costs.*999\.00/, /nothing more to pay/],
    ['ar', /500.*بس سعر باقتك.*999/, /مفيش حاجة تانية تدفعها/],
  ] as const)(
    '%s: a receipt below the price names both amounts, never "nothing more to pay", in every waiting state',
    async (locale, says, never) => {
      for (const [state, status] of [
        [waiting, 'past_due'],
        [receiptThenCancel, 'past_due'],
        [cancelThenReceipt, 'active'],
        [closedWaiting, 'canceled'],
      ] as const) {
        const text = await open(locale, { ...state, receipt: low }, status);
        expect(text).toMatch(says);
        expect(text).not.toMatch(never);
        cleanup();
      }
    }
  );

  it.each(['en', 'ar'] as const)(
    '%s: cancelled with no receipt: nothing is due, and no reminder is promised',
    async locale => {
      const none = { waiting: false, keepsOpen: false, receipt: null, rejected: null };
      const t = (locale === 'ar' ? ar : en).billing;
      const text = await open(locale, { ...none, cancelAt: LATER }, 'active', LATER);
      expect(text).toContain(t.notice.canceledNothingDue);
      expect(text).not.toContain(t.pay.instapayRenewalNote);
      cleanup();
      // a trial shows the transfer form: the same merchant reads what a receipt does
      expect(await open(locale, { ...none, cancelAt: LATER }, 'trialing', LATER)).toContain(
        t.notice.canceledPayHint
      );
    }
  );

  it.each([
    [waiting, 'past_due', DUE, 'confirmCancelReceipt'],
    [rejected(false), 'past_due', DUE, 'confirmCancelNow'],
    [rejected(true, true), 'past_due', DUE, 'confirmCancelNow'],
    [rejected(false), 'active', LATER, 'confirmCancel'],
  ] as const)('what pressing cancel says first (%#)', async (state, status, ends, key) => {
    for (const [locale, t] of [
      ['en', en.billing],
      ['ar', ar.billing],
    ] as const) {
      confirm.mockClear();
      await open(locale, state, status, ends);
      fireEvent.click(screen.getByRole('button', { name: t.cancelPlan }));
      expect(confirm.mock.calls[0][0].consequence).toBe(t[key]);
      cleanup();
    }
  });
});
