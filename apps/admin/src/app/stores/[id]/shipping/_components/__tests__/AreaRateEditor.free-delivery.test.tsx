// @vitest-environment jsdom
/** Free delivery (0) is shown as 0, and an empty price is never saved as 0. */
import { createRef } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPut: vi.fn(),
  apiPost: vi.fn(),
  apiFetch: vi.fn(),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../../../../../../lib/api', () => api);
vi.mock('@/lib/api', () => api);
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('@/i18n/useT', () => {
  const t = (k: string, v?: Record<string, unknown>) => (v ? `${k}|${JSON.stringify(v)}` : k);
  return { useT: () => t };
});
vi.mock('@ebda/ui', async original => ({
  ...(await original<Record<string, unknown>>()),
  useToast: () => toast,
}));

import { AreaRateEditor, type AreaRateEditorHandle } from '../AreaRateEditor';
import { feeFieldOf, isFreeFee } from '../areaRateValidation';

const rate = (over: Record<string, unknown>) => ({
  id: 'r1',
  country: 'Egypt',
  countryAr: 'مصر',
  governorate: 'Cairo',
  governorateAr: 'القاهرة',
  area: 'Maadi',
  areaAr: 'المعادي',
  deliveryFee: 0,
  freeShippingThreshold: null,
  isActive: true,
  ...over,
});

async function editorWith(rates: unknown[]) {
  api.apiGet.mockResolvedValue({ data: { rates }, error: null });
  const ref = createRef<AreaRateEditorHandle>();
  render(<AreaRateEditor ref={ref} storeId="s1" />);
  await waitFor(() => expect(api.apiGet).toHaveBeenCalled());
  await act(async () => {});
  return ref;
}

beforeEach(() => {
  vi.clearAllMocks();
  api.apiPut.mockResolvedValue({ data: {}, error: null });
});
afterEach(cleanup);

describe('the price field', () => {
  it('shows a stored 0 of an active area as 0.00, and no price as empty', () => {
    expect(feeFieldOf({ deliveryFee: 0, isActive: true })).toBe('0.00');
    expect(feeFieldOf({ deliveryFee: 0, isActive: false })).toBe('');
    expect(feeFieldOf({ deliveryFee: 4500, isActive: false })).toBe('45.00');
  });
  it('only a written 0 is free', () => {
    expect(isFreeFee('0.00')).toBe(true);
    expect(isFreeFee('0')).toBe(true);
    expect(isFreeFee('')).toBe(false);
    expect(isFreeFee('5')).toBe(false);
  });
});

describe('saving', () => {
  it('a stored free area goes back as 0, unchanged', async () => {
    const ref = await editorWith([rate({})]);
    await act(async () => {
      expect(await ref.current!.save()).toBe(true);
    });
    const sent = api.apiPut.mock.calls[0][1].rates;
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ area: 'Maadi', deliveryFee: 0, isActive: true });
  });

  it('a price that was emptied is asked for, never saved as free', async () => {
    const ref = await editorWith([rate({ deliveryFee: 4500 })]);
    fireEvent.click(screen.getByText('Cairo'));
    const field = screen.getByDisplayValue('45.00') as HTMLInputElement;
    fireEvent.change(field, { target: { value: '' } });
    expect(field.placeholder).toBe('noPrice');
    await act(async () => {
      expect(await ref.current!.save()).toBe(false);
    });
    expect(api.apiPut).not.toHaveBeenCalled();
    expect(toast.error.mock.calls[0][1]).toBe('activeWithoutFee|{"count":1,"areas":"Maadi"}');
    // below 0 is not a price either: it used to become 0
    fireEvent.change(field, { target: { value: '-5' } });
    await act(async () => {
      expect(await ref.current!.save()).toBe(false);
    });
    expect(api.apiPut).not.toHaveBeenCalled();
    // a written 0 is the owner's word: saved as free, and said beside the field
    fireEvent.change(field, { target: { value: '0' } });
    expect(screen.getByText('currency · freeDelivery')).toBeTruthy();
    await act(async () => {
      expect(await ref.current!.save()).toBe(true);
    });
    expect(api.apiPut.mock.calls[0][1].rates[0]).toMatchObject({ area: 'Maadi', deliveryFee: 0 });
  });
});
