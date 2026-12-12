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
import { forgetDeliveryDraft, loadDeliveryDraft, readDeliveryDraft } from './delivery-answer';
import type { DeliveryChoice } from './types';

afterEach(() => {
  cleanup();
  forgetDeliveryDraft('s1');
  vi.clearAllMocks();
});

/** Delivery already answered as free unless a test says otherwise. */
function setup(initialCod = true, delivery: DeliveryChoice = { mode: 'free' }) {
  const onDone = vi.fn();
  const onDeliverySaved = vi.fn();
  const view = render(
    <PaymentStep
      storeId="s1"
      initialCod={initialCod}
      delivery={delivery}
      onDeliverySaved={onDeliverySaved}
      onBack={vi.fn()}
      onDone={onDone}
    />
  );
  return { onDone, onDeliverySaved, unmount: view.unmount };
}
const D = 'onboarding.flow.payment.delivery';
const choice = (key: 'onePrice' | 'free') =>
  screen.getByRole('radio', { name: `${D}.${key}` }) as HTMLInputElement;
const amount = () => screen.getByLabelText(`${D}.amountLabel`) as HTMLInputElement;
const type = (value: string) => fireEvent.change(amount(), { target: { value } });
const deliveryCalls = () =>
  apiPut.mock.calls.filter(c => String(c[0]).endsWith('/delivery')).map(c => c[1]);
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

describe('the delivery question', () => {
  it('starts with nothing chosen and no amount; Continue asks for an answer and saves nothing', () => {
    const { onDone } = setup(true, { mode: 'none' });
    expect([choice('onePrice').checked, choice('free').checked]).toEqual([false, false]);
    expect(screen.queryByLabelText(`${D}.amountLabel`)).toBeNull();
    fireEvent.click(next());
    expect(screen.getByRole('alert').textContent).toBe(`${D}.chooseOne`);
    fireEvent.click(choice('onePrice'));
    expect(amount().value).toBe('');
    fireEvent.click(next());
    expect(screen.getByRole('alert').textContent).toBe(`${D}.amountMissing`);
    expect(apiPut).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('pounds as typed become whole piasters: decimals, Arabic digits; 0, negative, too large and text are refused', () => {
    const read = (a: string) => readDeliveryDraft({ mode: 'one_price', amount: a });
    for (const [typed, feeMinor] of [
      ['60', 6000],
      ['60.5', 6050],
      ['0.29', 29],
      ['٦٠', 6000],
      ['٦٠٫٥٠', 6050],
      ['10000', 1_000_000],
    ] as const)
      expect(read(typed), typed).toEqual({ body: { mode: 'one_price', feeMinor } });
    for (const [typed, problem] of [
      ['0', 'amountZero'],
      ['٠', 'amountZero'],
      ['-5', 'amountInvalid'],
      ['60.555', 'amountInvalid'],
      ['ستين', 'amountInvalid'],
      ['10000.01', 'amountTooBig'],
      ['99999999999', 'amountTooBig'],
    ] as const)
      expect(read(typed), typed).toEqual({ problem });
  });

  it('one price is saved after the payment methods, then the step continues', async () => {
    apiPut.mockResolvedValue({ data: { mode: 'one_price', feeMinor: 6050 }, error: null });
    const { onDone, onDeliverySaved } = setup(true, { mode: 'none' });
    fireEvent.click(choice('onePrice'));
    type('٦٠٫٥');
    fireEvent.click(next());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(deliveryCalls()).toEqual([
      { mode: 'one_price', feeMinor: 6050, loaded: { mode: 'none' } },
    ]);
    expect(onDeliverySaved).toHaveBeenCalledWith({ mode: 'one_price', feeMinor: 6050 });
  });

  it('free delivery is its own answer', async () => {
    apiPut.mockResolvedValue({ data: { mode: 'free' }, error: null });
    const { onDone } = setup(true, { mode: 'none' });
    fireEvent.click(choice('free'));
    fireEvent.click(next());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(deliveryCalls()).toEqual([{ mode: 'free', loaded: { mode: 'none' } }]);
  });

  it('a price changed in settings meanwhile is shown with the reason, and is not written over', async () => {
    const current = { mode: 'one_price', feeMinor: 7000 };
    apiPut.mockImplementation(async (url: string) =>
      url.endsWith('/delivery')
        ? {
            data: null,
            error: {
              status: 409,
              code: 'DELIVERY_PRICE_CHANGED',
              message: 'x',
              details: { current },
            },
          }
        : { data: {}, error: null }
    );
    const loaded: DeliveryChoice = { mode: 'one_price', feeMinor: 5000 };
    const { onDone, onDeliverySaved } = setup(true, loaded);
    type('60');
    fireEvent.click(next());
    expect((await screen.findByRole('alert')).textContent).toBe(`${D}.changed`);
    expect(deliveryCalls()).toEqual([{ mode: 'one_price', feeMinor: 6000, loaded }]);
    expect(amount().value).toBe('70.00');
    expect(onDeliverySaved).toHaveBeenCalledWith(current);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('a draft typed over an older price is dropped once the store holds another one', () => {
    const first = setup(true, { mode: 'one_price', feeMinor: 5000 });
    type('60');
    first.unmount();
    setup(true, { mode: 'one_price', feeMinor: 7000 });
    expect(amount().value).toBe('70.00');
  });

  it('a failed save keeps what was typed, says it was the delivery price and does not continue', async () => {
    apiPut.mockImplementation(async (url: string) =>
      url.endsWith('/delivery')
        ? { data: null, error: { status: 500, code: 'X', message: 'x' } }
        : { data: {}, error: null }
    );
    const { onDone } = setup(true, { mode: 'none' });
    fireEvent.click(choice('onePrice'));
    type('75');
    fireEvent.click(next());
    expect((await screen.findByRole('alert')).textContent).toBe(`${D}.saveFailed`);
    expect([choice('onePrice').checked, amount().value]).toEqual([true, '75']);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('going back and a reload keep what was typed; what is saved is shown when nothing new was typed', () => {
    const first = setup(true, { mode: 'none' });
    fireEvent.click(choice('onePrice'));
    type('75');
    first.unmount();
    setup(true, { mode: 'none' });
    expect([choice('onePrice').checked, amount().value]).toEqual([true, '75']);
    // a reload has only the tab's storage
    expect(JSON.parse(window.sessionStorage.getItem('ebda.setup.delivery.s1')!)).toEqual({
      mode: 'one_price',
      amount: '75',
      over: 'none',
    });
    window.sessionStorage.setItem(
      'ebda.setup.delivery.reloaded',
      JSON.stringify({ mode: 'one_price', amount: '80', over: 'none' })
    );
    expect(loadDeliveryDraft('reloaded', { mode: 'none' })).toEqual({
      mode: 'one_price',
      amount: '80',
    });
    expect(loadDeliveryDraft('other', { mode: 'none' })).toEqual({ mode: '', amount: '' });
    expect(loadDeliveryDraft('other', { mode: 'one_price', feeMinor: 6050 })).toEqual({
      mode: 'one_price',
      amount: '60.50',
    });
  });

  it('prices set in settings are not asked again and not written over', async () => {
    apiPut.mockResolvedValue({ data: {}, error: null });
    const { onDone } = setup(true, { mode: 'custom' });
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getByRole('link', { name: `${D}.openSettings` }).getAttribute('href')).toBe(
      '/stores/s1/shipping'
    );
    fireEvent.click(next());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(deliveryCalls()).toEqual([]);
  });
});
