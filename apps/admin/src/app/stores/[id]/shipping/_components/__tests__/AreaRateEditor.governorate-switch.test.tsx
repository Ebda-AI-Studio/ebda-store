// @vitest-environment jsdom
/**
 * Delivery prices: the number beside a governorate counts the areas that are delivered to, and
 * one switch per governorate turns all its areas off or on while keeping the typed prices.
 */
import { createRef } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EGYPT_GOVERNORATES, isAddedArea } from '@ebda/shared';

/** The number after the slash is the governorate's whole list of areas (it grows with EGYPT-CITIES-1). */
const CAIRO_AREAS = EGYPT_GOVERNORATES.find(g => g.en === 'Cairo')!.areas.length;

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

const rate = (area: string, over: Record<string, unknown>) => ({
  id: area,
  country: 'Egypt',
  countryAr: 'مصر',
  governorate: 'Cairo',
  governorateAr: 'القاهرة',
  area,
  areaAr: area,
  deliveryFee: 5000,
  freeShippingThreshold: null,
  isActive: true,
  ...over,
});

async function open(rates: unknown[]) {
  api.apiGet.mockResolvedValue({ data: { rates }, error: null });
  const ref = createRef<AreaRateEditorHandle>();
  render(<AreaRateEditor ref={ref} storeId="s1" />);
  await waitFor(() => expect(api.apiGet).toHaveBeenCalled());
  await act(async () => {});
  return ref;
}
const isOn = (area: string) =>
  screen.getByRole('switch', { name: area }).getAttribute('aria-checked') === 'true';

beforeEach(() => {
  vi.clearAllMocks();
  api.apiPut.mockResolvedValue({ data: {}, error: null });
});
afterEach(cleanup);

describe('governorate count', () => {
  it('areas that only have a price are not delivered to: no count', async () => {
    await open([
      rate('Maadi', { isActive: false }),
      rate('Zamalek', { isActive: false, deliveryFee: 4000 }),
    ]);
    expect(screen.queryByText(new RegExp(`^\\d+ / ${CAIRO_AREAS}$`))).toBeNull();
  });

  it('counts the areas that are on', async () => {
    await open([rate('Maadi', {}), rate('Zamalek', { isActive: false })]);
    expect(screen.getByText(`1 / ${CAIRO_AREAS}`)).toBeTruthy();
  });
});

describe('new areas to price (EGYPT-CITIES-PRICE-1)', () => {
  const cairo = EGYPT_GOVERNORATES.find(g => g.en === 'Cairo')!;
  const wholeCairo = (over: Record<string, unknown> = {}) =>
    cairo.areas
      .filter(a => !isAddedArea('Cairo', a.en))
      .map(a => rate(a.en, { areaAr: a.ar, ...over }));

  it('a governorate priced in part (even at one price) tells the owner its new areas are unpriced', async () => {
    await open([rate('Maadi', {}), rate('Zamalek', {})]);
    fireEvent.click(screen.getByText('Cairo'));
    expect(screen.getByTestId('new-areas-to-price')).toBeTruthy();
    expect(screen.queryByTestId('new-areas-follow')).toBeNull();
  });

  it('a governorate priced as a whole at one price says its new areas follow it', async () => {
    await open(wholeCairo());
    fireEvent.click(screen.getByText('Cairo'));
    expect(screen.getByTestId('new-areas-follow')).toBeTruthy();
    expect(screen.queryByTestId('new-areas-to-price')).toBeNull();
  });

  it('one different price in the whole governorate takes the follow rule away, like checkout', async () => {
    const rows = wholeCairo();
    rows[0] = { ...rows[0]!, deliveryFee: 9000 };
    await open(rows);
    fireEvent.click(screen.getByText('Cairo'));
    expect(screen.getByTestId('new-areas-to-price')).toBeTruthy();
    expect(screen.queryByTestId('new-areas-follow')).toBeNull();
  });
});

describe('a reload that fails after an edit', () => {
  it('leaves nothing to save: the discarded edit is neither offered nor written', async () => {
    api.apiGet.mockResolvedValue({ data: { rates: [rate('Maadi', {})] }, error: null });
    const ref = createRef<AreaRateEditorHandle>();
    const onDirtyChange = vi.fn();
    render(<AreaRateEditor ref={ref} storeId="s1" onDirtyChange={onDirtyChange} />);
    fireEvent.click(await screen.findByText('Cairo'));
    fireEvent.click(screen.getByRole('switch', { name: 'allAreas' }));
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    api.apiGet.mockResolvedValue({ data: null, error: { message: 'boom' } });
    await act(async () => ref.current!.reset());
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    await act(async () => {
      expect(await ref.current!.save()).toBe(false);
    });
    expect(api.apiPut).not.toHaveBeenCalled();
  });
});

describe('one switch per governorate', () => {
  it('off turns every area off and keeps the typed prices', async () => {
    const ref = await open([rate('Maadi', {}), rate('Zamalek', { deliveryFee: 4000 })]);
    fireEvent.click(screen.getByText('Cairo'));
    const all = screen.getByRole('switch', { name: 'allAreas' });
    expect(all.getAttribute('aria-checked')).toBe('true'); // some areas are delivered to
    fireEvent.click(all);
    expect(isOn('Maadi')).toBe(false);
    expect(isOn('Zamalek')).toBe(false);
    expect((screen.getByLabelText('feeLabel – Maadi') as HTMLInputElement).value).toBe('50.00');
    expect((screen.getByLabelText('feeLabel – Zamalek') as HTMLInputElement).value).toBe('40.00');
    expect(screen.queryByText(new RegExp(`^\\d+ / ${CAIRO_AREAS}$`))).toBeNull();
    await act(async () => {
      expect(await ref.current!.save()).toBe(true);
    });
    const sent = api.apiPut.mock.calls[0][1].rates as {
      area: string;
      isActive: boolean;
      deliveryFee: number;
    }[];
    expect(sent.find(r => r.area === 'Zamalek')).toMatchObject({
      isActive: false,
      deliveryFee: 4000,
    });
  });

  it('on turns on the priced areas and never an area without a price', async () => {
    await open([
      rate('Maadi', { isActive: false }),
      rate('Zamalek', { isActive: false, deliveryFee: 4000 }),
    ]);
    fireEvent.click(screen.getByText('Cairo'));
    fireEvent.click(screen.getByRole('switch', { name: 'allAreas' }));
    expect(isOn('Maadi')).toBe(true);
    expect(isOn('Zamalek')).toBe(true);
    expect(isOn('Nasr City')).toBe(false); // no price: stays off
    expect(screen.getByText(`2 / ${CAIRO_AREAS}`)).toBeTruthy();
  });
});
