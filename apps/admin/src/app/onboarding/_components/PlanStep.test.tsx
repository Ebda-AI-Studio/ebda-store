// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiPut, apiGet, apiPost } = vi.hoisted(() => ({
  apiPut: vi.fn(),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}));
vi.mock('../../../lib/api', () => ({ apiPut, apiGet, apiPost }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
// The trial-end text lives in packages/shared: read its source so this test never depends on a built dist/.
vi.mock('@ebda/shared', async importOriginal => ({
  ...(await importOriginal<object>()),
  ...(await import('../../../../../../packages/shared/src/trial-end')),
}));
vi.mock('@/i18n/useT', () => {
  const useT = (ns?: string) => (key: string, vars?: Record<string, unknown>) =>
    `${ns ? `${ns}.` : ''}${key}${vars ? `:${JSON.stringify(vars)}` : ''}`;
  return { useT };
});

import { PlanStep } from './PlanStep';
import { STATIC_PLANS } from '../../../components/billing/plans';
import { billingFixture } from '../../../components/billing/fixtures';
import type { BillingInfo } from '../../../components/billing/types';

const stored = new Map<string, string>();
beforeEach(() => {
  apiPut.mockResolvedValue({ data: {}, error: null });
  stored.clear();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => void stored.set(k, v),
    },
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const plan = (name: RegExp) => screen.getByRole('radio', { name }) as HTMLInputElement;
const price = (code: string) =>
  card(code).querySelector('[data-testid="plan-price"]') as HTMLElement;
const card = (code: string) => document.querySelector(`[data-plan="${code}"]`) as HTMLElement;

function setup(
  billing: BillingInfo | null = billingFixture({ trialCardMode: 'pay_at_trial_end' })
) {
  const props = {
    onDone: vi.fn(),
    onBack: vi.fn(),
    onPlanSaved: vi.fn(),
    onBillingChange: vi.fn(),
  };
  render(
    <PlanStep
      plans={STATIC_PLANS}
      initial={{ planCode: 'growth', interval: 'monthly' }}
      storeId="s1"
      billing={billing}
      {...props}
    />
  );
  return props;
}

describe('PlanStep', () => {
  it('shows the three public plans with the locked EGP prices, monthly then annual', () => {
    expect(STATIC_PLANS.map(p => p.code)).toEqual(['basic', 'growth', 'business']);
    setup();
    expect(screen.getByText(/onboarding.flow.plan.trialNote/)).toBeTruthy();
    expect(screen.getByTestId('trial-end').textContent).toContain('Your trial ends on');
    expect(card('basic').textContent).toContain('EGP 1,490');
    expect(card('growth').textContent).toContain('EGP 3,490');
    expect(card('business').textContent).toContain('EGP 9,990');
    expect(plan(/Growth/).checked).toBe(true);
    expect(card('basic').textContent).toContain('onboarding.flow.plan.perMonth');

    fireEvent.click(screen.getByRole('button', { name: /onboarding\.flow\.plan\.yearly/ }));
    // Annual = 25% off: nine monthly payments for twelve months.
    expect(card('basic').textContent).toContain('EGP 13,410');
    expect(card('basic').textContent).toContain('onboarding.flow.plan.perYear');
  });

  it('cards sit side by side only where each one can hold its price: not in the narrow column from lg up', () => {
    setup();
    // From lg the setup card is about 420px wide: three columns leave 95px for a price of up to 125px.
    const group = screen.getByRole('radiogroup');
    expect(group.className).toContain('md:grid-cols-3');
    expect(group.className).toContain('lg:grid-cols-1');
  });

  it('prices are whole pounds without ".00" and never break over two lines or touch the card edge', () => {
    setup();
    for (const code of ['basic', 'growth', 'business']) {
      expect(price(code).textContent).not.toMatch(/\.00/);
      const amount = price(code).querySelector('[data-testid="plan-amount"]') as HTMLElement;
      expect(amount.className).toContain('whitespace-nowrap');
      expect(amount.textContent).toMatch(/^EGP [\d,]+$/);
    }
    // three narrow columns inside the setup card: tighter padding and figure so the amount keeps its edge room
    const face = card('basic').querySelector('[data-testid="plan-face"]') as HTMLElement;
    expect(face.className).toContain('md:p-4');
    expect(price('basic').className).toContain('md:text-xl');
  });

  it('card anatomy matches marketing pricing: name, price, who it is for, four lines with a check, a radio', () => {
    setup();
    const growth = card('growth');
    expect(growth.querySelector('input[type="radio"]')).toBeTruthy();
    expect(growth.textContent).toContain('Growth');
    expect(growth.textContent).toContain('onboarding.flow.plan.who.growth');
    const lines = growth.querySelectorAll('li');
    expect(lines).toHaveLength(4);
    for (const li of lines) expect(li.querySelector('svg')).toBeTruthy();
    // Lines come from the plan's real limits (same four as the marketing card).
    expect(lines[0]!.textContent).toContain('onboarding.flow.plan.feat.orders');
    // Phones: Growth first. Desktop: the catalogue order.
    expect(growth.className).toContain('max-md:order-first');
    expect(card('basic').className).not.toContain('max-md:order-first');
    // No "most popular" pill: marketing does not show one.
    expect(growth.textContent).not.toMatch(/popular|الأكتر اختيارًا/);
  });

  it('PLAN-CAPS-1216: the Basic card names its product cap from the plan limits, never "Unlimited products"', () => {
    setup();
    const basic = card('basic').textContent ?? '';
    expect(basic).toContain('onboarding.flow.plan.feat.products:{"n":"500"}');
    for (const code of ['basic', 'growth', 'business'])
      expect(card(code).textContent).not.toContain('productsUnlimited');
  });

  it('GROWTH-SUPPORT-SAME-1222: no plan card names a support level, every plan has the same support', async () => {
    setup();
    for (const code of ['basic', 'growth', 'business'])
      expect(card(code).textContent).not.toMatch(/support/i);
    // Business keeps four lines: its fourth is now the same perk line as Growth.
    expect(card('business').querySelectorAll('li')[3]!.textContent).toBe(
      card('growth').querySelectorAll('li')[3]!.textContent
    );
    // Nor does any admin string, in either language, promise a plan faster or better support.
    for (const messages of [
      (await import('../../../i18n/messages/en.json')).default,
      (await import('../../../i18n/messages/ar.json')).default,
    ])
      expect(JSON.stringify(messages)).not.toMatch(
        /priority support|dedicated support|دعم بالأولوية|أولوية (في )?الدعم|دعم مميز/i
      );
  });

  it('selecting a card saves at once with the existing trial-plan call and remembers it', async () => {
    const { onPlanSaved } = setup();
    fireEvent.click(plan(/Business/));
    await waitFor(() =>
      expect(onPlanSaved).toHaveBeenCalledWith({ planCode: 'business', interval: 'monthly' })
    );
    expect(apiPut).toHaveBeenCalledWith('/api/v1/stores/s1/billing/trial-plan', {
      planCode: 'business',
      interval: 'monthly',
    });
    expect(JSON.parse(stored.get('ebda.signup.plan')!)).toEqual({
      planCode: 'business',
      interval: 'monthly',
    });
    expect(plan(/Business/).checked).toBe(true);
  });

  it('shows the error and keeps the previous plan when the trial is over', async () => {
    apiPut.mockResolvedValueOnce({ data: null, error: { code: 'NOT_TRIALING', status: 409 } });
    const { onPlanSaved } = setup();
    fireEvent.click(plan(/Basic/));
    expect((await screen.findByRole('alert')).textContent).toBe('onboarding.flow.plan.notTrialing');
    expect(onPlanSaved).not.toHaveBeenCalled();
    expect(plan(/Growth/).checked).toBe(true);
  });

  it('the billing half sits under the cards, titled as the merchant own subscription, never as customer payments', () => {
    setup();
    const heading = screen.getByRole('heading', { name: 'onboarding.flow.billing.title' });
    expect(heading.tagName).toBe('H3');
    expect(screen.getByText('onboarding.flow.billing.subtitle')).toBeTruthy();
    // Plan cards come first in the document, the billing half after them.
    const cards = card('growth');
    expect(cards.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The customer-payment step has its own, different title key.
    expect(screen.queryByText('onboarding.flow.payment.title')).toBeNull();
  });

  it('Continue unlocks once a way to pay is in place (or none can be offered), and goes forward', () => {
    const { onDone } = setup(billingFixture());
    const next = screen.getByRole('button', { name: 'onboarding.flow.next' }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    cleanup();
    const again = setup(billingFixture({ hasPaymentMethod: true, billingMethod: 'card' }));
    const next2 = screen.getByRole('button', { name: 'onboarding.flow.next' }) as HTMLButtonElement;
    expect(next2.disabled).toBe(false);
    fireEvent.click(next2);
    expect(again.onDone).toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('a plan card is the marketing pricing card: a hairline card, the chosen one marked by its border only (row 820, B2.2)', () => {
    setup();
    for (const code of ['basic', 'growth', 'business']) {
      const face = card(code).querySelector('[data-testid="plan-face"]') as HTMLElement;
      expect(face.className).toContain('rounded-md');
      expect(face.className).not.toContain('bg-primary');
    }
    const chosen = card('growth').querySelector('[data-testid="plan-face"]') as HTMLElement;
    expect(chosen.className).toContain('border-primary');
  });
});
