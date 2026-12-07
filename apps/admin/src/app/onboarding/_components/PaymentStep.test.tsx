// @vitest-environment jsdom
/** B2.4: two switch rows with programmatic labels, the InstaPay disclosure, the at-least-one rule, the muted last line. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const apiPut = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', () => ({ apiPut }));
vi.mock('@/i18n/useT', () => ({
  useT: (ns?: string) => (key: string) => `${ns ? `${ns}.` : ''}${key}`,
}));

import { PaymentStep } from './PaymentStep';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function setup(initialCod = true) {
  const onDone = vi.fn();
  render(<PaymentStep storeId="s1" initialCod={initialCod} onBack={vi.fn()} onDone={onDone} />);
  return { onDone };
}
const cod = () => screen.getByRole('switch', { name: 'onboarding.flow.payment.cod' });
const insta = () => screen.getByRole('switch', { name: 'onboarding.flow.payment.instapay' });
const next = () =>
  screen.getByRole('button', { name: 'onboarding.flow.next' }) as HTMLButtonElement;

describe('PaymentStep', () => {
  it('has two switch rows named by their row titles and described by their lines; cash on delivery starts on', () => {
    setup();
    expect(cod().getAttribute('aria-checked')).toBe('true');
    expect(insta().getAttribute('aria-checked')).toBe('false');
    expect(cod().getAttribute('aria-describedby')).toBeTruthy();
    const desc = document.getElementById(cod().getAttribute('aria-describedby')!)!;
    expect(desc.textContent).toBe('onboarding.flow.payment.codDesc');
    // 44 px hit area (h-11) and a 56 px row (min-h-14).
    expect(cod().className).toContain('h-11');
    expect(cod().closest('li')!.firstElementChild!.className).toContain('min-h-14');
    expect(screen.getByText('onboarding.flow.payment.moreLater').className).toContain(
      'text-muted-foreground'
    );
  });

  it('InstaPay fields are in a disclosure that is inert (not tabbable) until the switch is on', () => {
    setup();
    const region = document.querySelector('[data-state]')!;
    expect(region.getAttribute('data-state')).toBe('closed');
    expect(region.hasAttribute('inert')).toBe(true);
    expect(region.getAttribute('aria-hidden')).toBe('true');
    expect(region.className).toContain('duration-200');
    expect(region.className).toContain('motion-reduce:transition-none');
    // Not focusable while closed: inert (React 18 string attribute) hides the three fields from Tab.
    expect(region.querySelectorAll('input')).toHaveLength(3);
    expect(region.matches('[inert]')).toBe(true);
    fireEvent.click(insta());
    expect(region.getAttribute('data-state')).toBe('open');
    expect(region.hasAttribute('inert')).toBe(false);
    expect(screen.getByLabelText('onboarding.flow.payment.handleLabel')).toBeTruthy();
    expect(screen.getByLabelText('onboarding.flow.payment.phoneLabel')).toBeTruthy();
    expect(screen.getByLabelText('onboarding.flow.payment.accountNameLabel')).toBeTruthy();
  });

  it('needs at least one method: switching the last one off shows the rule and locks Continue', () => {
    setup();
    expect(screen.queryByText('onboarding.flow.payment.needOne')).toBeNull();
    fireEvent.click(cod());
    expect(screen.getByText('onboarding.flow.payment.needOne')).toBeTruthy();
    expect(next().disabled).toBe(true);
    fireEvent.click(cod());
    expect(next().disabled).toBe(false);
  });

  it('InstaPay on without a handle or phone is blocked with the reason', () => {
    setup();
    fireEvent.click(insta());
    expect(next().disabled).toBe(true);
    expect(screen.getByText('onboarding.flow.payment.needHandleOrPhone')).toBeTruthy();
  });

  it('saves with the existing request and continues', async () => {
    apiPut.mockResolvedValue({ data: {}, error: null });
    const { onDone } = setup();
    fireEvent.click(next());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(apiPut).toHaveBeenCalledWith('/api/v1/onboarding/stores/s1/payment-methods', {
      cod: true,
    });
  });
});
