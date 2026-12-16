// @vitest-environment jsdom
/**
 * Register row 3238 (D8): on a refund of every line the merchant chooses whether the delivery fee goes back or stays with the shop.
 * The dialog asks only when the server says there is a fee to choose about (`preview.deliveryFee.applicable`) and the way of paying
 * back is not the provider; nothing is preselected; the figures shown are re-read for the choice; the choice is sent with the confirm.
 * Ar + en copy exists, and every choice is a 44 px row.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('next-intl', () => {
  const t = Object.assign(
    (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    { has: () => true }
  );
  return { useTranslations: () => t, useLocale: () => 'en' };
});
const apiGet = vi.fn();
vi.mock('../../../../../lib/api', () => ({ apiGet: (...a: unknown[]) => apiGet(...a) }));

import { RefundMethodModal, feePreselectForReason } from './RefundMethodModal';
import ar from '../../../../../i18n/messages/ar.json';
import en from '../../../../../i18n/messages/en.json';

const GATEWAY = {
  available: false,
  amount: null,
  refundableRemaining: null,
  unavailableReason: 'NO_COMPLETED_PAYMENT',
};
const preview = (recordedAmount: number, applicable = true) => ({
  data: {
    preview: {
      isFullReturn: true,
      recordedAmount,
      deliveryFee: { applicable, amountMinor: applicable ? 6000 : 0 },
      gateway: GATEWAY,
    },
  },
  error: null,
});

const radio = (name: string, value: string) =>
  document.querySelector(`input[name="${name}"][value="${value}"]`) as HTMLInputElement | null;
const next = () => screen.getByRole('button', { name: 'continue' }) as HTMLButtonElement;

function open(onConfirm = vi.fn(), returnReason?: string) {
  render(
    <RefundMethodModal
      open
      storeId="s1"
      returnId="r1"
      onConfirm={onConfirm}
      onClose={vi.fn()}
      returnReason={returnReason}
    />
  );
  return onConfirm;
}

beforeEach(() => apiGet.mockReset());
afterEach(cleanup);

describe('delivery fee choice in the refund dialog', () => {
  it('asks for a choice, preselects nothing, and Continue waits for it', async () => {
    apiGet.mockResolvedValue(preview(10000));
    open();
    await waitFor(() => expect(radio('refundMethod', 'bank_transfer')?.disabled).toBe(false));
    expect(document.querySelector('[data-testid="delivery-fee-choice"]')).toBeNull(); // no method yet
    fireEvent.click(radio('refundMethod', 'bank_transfer')!);
    expect(document.querySelector('[data-testid="delivery-fee-choice"]')).not.toBeNull();
    expect(radio('deliveryFee', 'returned')!.checked).toBe(false);
    expect(radio('deliveryFee', 'kept')!.checked).toBe(false);
    expect(next().disabled).toBe(true);
    fireEvent.click(radio('deliveryFee', 'kept')!);
    await waitFor(() => expect(next().disabled).toBe(false));
  });

  it('re-reads the figures for the choice, and sends the choice with the confirm', async () => {
    apiGet.mockResolvedValue(preview(10000));
    const onConfirm = open();
    await waitFor(() => expect(radio('refundMethod', 'cash')?.disabled).toBe(false));
    fireEvent.click(radio('refundMethod', 'cash')!);
    apiGet.mockResolvedValue(preview(16000));
    fireEvent.click(radio('deliveryFee', 'returned')!);
    await waitFor(() =>
      expect(apiGet).toHaveBeenLastCalledWith(
        '/api/v1/stores/s1/returns/admin/r1/refund-preview?deliveryFee=returned'
      )
    );
    await waitFor(() => expect(document.body.textContent).toContain('160'));
    fireEvent.click(next());
    fireEvent.click(await screen.findByRole('button', { name: 'refundMethodConfirm' }));
    expect(onConfirm).toHaveBeenCalledWith('cash', undefined, 'returned');
  });

  // review of 7d285d58c2: the page keeps the modal mounted, so the next refund must start clean
  it('open, choose a delivery fee, cancel, open another return: its preview loads and Continue enables (the same after a confirm)', async () => {
    for (const how of ['cancel', 'confirm'] as const) {
      cleanup();
      apiGet.mockReset();
      apiGet.mockResolvedValue(preview(10000));
      const onConfirm = vi.fn();
      const onClose = vi.fn();
      const view = render(
        <RefundMethodModal
          open
          storeId="s1"
          returnId="r1"
          onConfirm={onConfirm}
          onClose={onClose}
        />
      );
      await waitFor(() => expect(radio('refundMethod', 'cash')?.disabled).toBe(false));
      fireEvent.click(radio('refundMethod', 'cash')!);
      apiGet.mockResolvedValue(preview(16000));
      fireEvent.click(radio('deliveryFee', 'returned')!);
      await waitFor(() => expect(next().disabled).toBe(false));
      if (how === 'confirm') {
        fireEvent.click(next());
        fireEvent.click(await screen.findByRole('button', { name: 'refundMethodConfirm' }));
        expect(onConfirm).toHaveBeenCalledWith('cash', undefined, 'returned');
      }
      // the page closes it (open={false}) and later opens it for another return, the component staying mounted
      view.rerender(
        <RefundMethodModal
          open={false}
          storeId="s1"
          returnId="r1"
          onConfirm={onConfirm}
          onClose={onClose}
        />
      );
      apiGet.mockReset();
      apiGet.mockResolvedValue(preview(5000));
      view.rerender(
        <RefundMethodModal
          open
          storeId="s1"
          returnId="r2"
          onConfirm={onConfirm}
          onClose={onClose}
        />
      );
      await waitFor(() => expect(radio('refundMethod', 'cash')?.disabled).toBe(false));
      // the first and only read is the plain one for the new return, and nothing is left chosen
      expect(apiGet).toHaveBeenCalledTimes(1);
      expect(apiGet).toHaveBeenCalledWith('/api/v1/stores/s1/returns/admin/r2/refund-preview');
      expect(radio('refundMethod', 'cash')!.checked).toBe(false);
      fireEvent.click(radio('refundMethod', 'cash')!);
      expect(radio('deliveryFee', 'returned')!.checked).toBe(false);
      expect(radio('deliveryFee', 'kept')!.checked).toBe(false);
      fireEvent.click(radio('deliveryFee', 'kept')!);
      apiGet.mockResolvedValue(preview(5000));
      await waitFor(() => expect(next().disabled).toBe(false));
    }
  });

  // AI review of #1479: a money figure on a confirm screen must be the one for the CURRENT choice
  it('Continue stays disabled while the figure for the new choice is being read, and a failed read blocks it', async () => {
    apiGet.mockResolvedValue(preview(10000));
    open();
    await waitFor(() => expect(radio('refundMethod', 'cash')?.disabled).toBe(false));
    fireEvent.click(radio('refundMethod', 'cash')!);
    let land: (v: unknown) => void = () => undefined;
    apiGet.mockReturnValue(new Promise(r => (land = r)));
    fireEvent.click(radio('deliveryFee', 'returned')!);
    await waitFor(() => expect(next().disabled).toBe(true)); // the read is in flight: still the old figure on screen
    land({ data: null, error: { code: 'X', message: 'x', status: 500 } });
    await waitFor(() => expect(document.body.textContent).toContain('previewError'));
    expect(next().disabled).toBe(true); // never confirm on a figure the server did not give for this choice
  });

  it('a slow first load never overwrites the figures read for a later choice', async () => {
    let landFirst: (v: unknown) => void = () => undefined;
    apiGet.mockReturnValueOnce(new Promise(r => (landFirst = r)));
    open();
    // the first read is still out; the merchant cannot pick a method until it lands, so land it, then race a re-read
    landFirst(preview(10000));
    await waitFor(() => expect(radio('refundMethod', 'cash')?.disabled).toBe(false));
    fireEvent.click(radio('refundMethod', 'cash')!);
    let landSecond: (v: unknown) => void = () => undefined;
    let landThird: (v: unknown) => void = () => undefined;
    apiGet.mockReturnValueOnce(new Promise(r => (landSecond = r)));
    fireEvent.click(radio('deliveryFee', 'kept')!);
    apiGet.mockReturnValueOnce(new Promise(r => (landThird = r)));
    fireEvent.click(radio('deliveryFee', 'returned')!);
    landThird(preview(16000)); // the newest read lands first
    await waitFor(() => expect(next().disabled).toBe(false));
    landSecond(preview(10000)); // the older one lands late and is dropped
    await new Promise(r => setTimeout(r, 20));
    expect(document.body.textContent).toContain('160');
    expect(document.body.textContent).not.toMatch(/(^|[^\d])100\.00/);
  });

  it('a card refund (original payment method) stays full: the choice is not offered for it', async () => {
    const withCard = preview(16000);
    withCard.data.preview.gateway = {
      available: true,
      amount: 16000,
      refundableRemaining: 16000,
      unavailableReason: null,
    } as never;
    apiGet.mockResolvedValue(withCard);
    open();
    await waitFor(() => expect(radio('refundMethod', 'original')?.disabled).toBe(false));
    fireEvent.click(radio('refundMethod', 'original')!);
    expect(document.querySelector('[data-testid="delivery-fee-choice"]')).toBeNull();
    await waitFor(() => expect(next().disabled).toBe(false));
    // and it is offered again for a method that is not the provider
    fireEvent.click(radio('refundMethod', 'bank_transfer')!);
    expect(document.querySelector('[data-testid="delivery-fee-choice"]')).not.toBeNull();
  });

  it('asks nothing when there is no delivery fee to choose about', async () => {
    apiGet.mockResolvedValue(preview(10000, false));
    const onConfirm = open();
    await waitFor(() => expect(radio('refundMethod', 'cash')?.disabled).toBe(false));
    fireEvent.click(radio('refundMethod', 'cash')!);
    expect(document.querySelector('[data-testid="delivery-fee-choice"]')).toBeNull();
    await waitFor(() => expect(next().disabled).toBe(false));
    fireEvent.click(next());
    fireEvent.click(await screen.findByRole('button', { name: 'refundMethodConfirm' }));
    expect(onConfirm).toHaveBeenCalledWith('cash');
  });

  it('English and Egyptian Arabic copy exist for the choice', () => {
    for (const bundle of [en, ar] as const) {
      const d = (bundle as { returns: { modal: { deliveryFee: Record<string, string> } } }).returns
        .modal.deliveryFee;
      for (const k of ['legend', 'hint', 'returned', 'kept', 'chooseFirst', 'cardReturned'])
        expect(typeof d[k], k).toBe('string');
      expect(d.legend).toContain('{amount}');
    }
  });
});

// RETURN-FEE-PRESELECT-1216: the choice starts from the return's reason; a card refund shows one fixed line
describe('delivery fee preselect by reason (RETURN-FEE-PRESELECT-1216)', () => {
  it('maps the reason codes: the shop fault returns it, a change of mind keeps it, anything else nothing', () => {
    for (const r of ['defective', 'wrong_item', 'not_as_described'])
      expect(feePreselectForReason(r)).toBe('returned');
    expect(feePreselectForReason('changed_mind')).toBe('kept');
    expect(feePreselectForReason('other')).toBeNull();
    expect(feePreselectForReason(undefined)).toBeNull();
  });

  it.each([
    ['defective', 'returned'],
    ['changed_mind', 'kept'],
  ])('reason %s preselects %s, and Continue is already enabled', async (reason, expected) => {
    apiGet.mockResolvedValue(preview(10000));
    open(vi.fn(), reason);
    await waitFor(() => expect(radio('refundMethod', 'cash')?.disabled).toBe(false));
    fireEvent.click(radio('refundMethod', 'cash')!);
    await waitFor(() => expect(radio('deliveryFee', expected)!.checked).toBe(true));
    await waitFor(() => expect(next().disabled).toBe(false));
  });

  it('the merchant can override the preselect, and the override is what is sent', async () => {
    apiGet.mockResolvedValue(preview(10000));
    const onConfirm = open(vi.fn(), 'defective');
    await waitFor(() => expect(radio('refundMethod', 'cash')?.disabled).toBe(false));
    fireEvent.click(radio('refundMethod', 'cash')!);
    await waitFor(() => expect(radio('deliveryFee', 'returned')!.checked).toBe(true));
    fireEvent.click(radio('deliveryFee', 'kept')!);
    await waitFor(() => expect(next().disabled).toBe(false));
    fireEvent.click(next());
    fireEvent.click(await screen.findByRole('button', { name: 'refundMethodConfirm' }));
    expect(onConfirm).toHaveBeenCalledWith('cash', undefined, 'kept');
  });

  it('reason other preselects nothing and Continue waits for a choice', async () => {
    apiGet.mockResolvedValue(preview(10000));
    open(vi.fn(), 'other');
    await waitFor(() => expect(radio('refundMethod', 'cash')?.disabled).toBe(false));
    fireEvent.click(radio('refundMethod', 'cash')!);
    expect(radio('deliveryFee', 'returned')!.checked).toBe(false);
    expect(radio('deliveryFee', 'kept')!.checked).toBe(false);
    expect(next().disabled).toBe(true);
  });

  it('a card refund shows the fee as returned with no choice, whatever the reason, and sends no fee choice', async () => {
    const withCard = preview(16000);
    withCard.data.preview.gateway = {
      available: true,
      amount: 16000,
      refundableRemaining: 16000,
      unavailableReason: null,
    } as never;
    apiGet.mockResolvedValue(withCard);
    const onConfirm = open(vi.fn(), 'changed_mind');
    await waitFor(() => expect(radio('refundMethod', 'original')?.disabled).toBe(false));
    fireEvent.click(radio('refundMethod', 'original')!);
    expect(document.querySelector('[data-testid="delivery-fee-card-returned"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="delivery-fee-choice"]')).toBeNull();
    await waitFor(() => expect(next().disabled).toBe(false));
    fireEvent.click(next());
    fireEvent.click(await screen.findByRole('button', { name: 'confirmSendRefund' }));
    expect(onConfirm).toHaveBeenCalledWith('original');
  });
});
