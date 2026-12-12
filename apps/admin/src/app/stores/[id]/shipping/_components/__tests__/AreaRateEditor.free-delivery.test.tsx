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

type Stored = { area: string; deliveryFee: number; isActive: boolean; [k: string]: unknown };
/** The editor on a store that keeps what it is sent, as the API does: a rate that is not sent stays as it is. */
async function editorOn(...rates: Stored[]) {
  const held = new Map(rates.map(r => [r.area, r]));
  const ref = await editorWith([]);
  api.apiGet.mockImplementation(async () => ({ data: { rates: [...held.values()] }, error: null }));
  api.apiPut.mockImplementation(async (_url: string, body: { rates: Stored[] }) => {
    for (const r of body.rates)
      held.set(r.area, {
        ...r,
        id: r.area,
        freeShippingThreshold: (r.freeShippingThreshold as number | undefined) ?? null,
      });
    return { data: {}, error: null };
  });
  const reload = () => act(async () => ref.current!.reset());
  await reload();
  fireEvent.click(screen.getByText('Cairo'));
  const field = (label: string, area: string) =>
    screen.getByLabelText(`${label} – ${area}`) as HTMLInputElement;
  const toggle = (area: string) => screen.getByRole('switch', { name: area });
  return {
    held,
    reload,
    flip: (area: string) => fireEvent.click(toggle(area)),
    price: (area: string, value: string) =>
      fireEvent.change(field('feeLabel', area), { target: { value } }),
    freeOver: (area: string, value: string) =>
      fireEvent.change(field('freeOverLabel', area), { target: { value } }),
    row: (area: string) => [
      toggle(area).getAttribute('aria-checked') === 'true' ? 'on' : 'off',
      field('feeLabel', area).value,
      field('freeOverLabel', area).value,
    ],
    save: async () => {
      let saved: boolean | undefined;
      await act(async () => {
        saved = await ref.current!.save();
      });
      return saved;
    },
  };
}
const area = (name: string, deliveryFee: number, isActive: boolean) =>
  rate({ id: name, area: name, areaAr: name, deliveryFee, isActive }) as unknown as Stored;

describe('what is stored after a save is what the screen shows', () => {
  it('free to off, a price to off, a price emptied and off, off to free, off to a price, all in one save', async () => {
    const e = await editorOn(
      area('Maadi', 0, true),
      area('Zamalek', 4500, true),
      area('Nasr City', 6000, true),
      area('Heliopolis', 0, false),
      area('Helwan', 0, false)
    );
    e.flip('Maadi');
    e.flip('Zamalek');
    e.price('Nasr City', '');
    e.flip('Nasr City');
    e.flip('Heliopolis');
    e.price('Heliopolis', '0');
    e.flip('Helwan');
    e.price('Helwan', '70');
    expect(await e.save()).toBe(true);
    expect(toast.success).toHaveBeenCalledTimes(1);

    const stored = (name: string) => {
      const r = e.held.get(name)!;
      return [r.isActive, r.deliveryFee];
    };
    expect(stored('Maadi')).toEqual([false, 0]);
    expect(stored('Zamalek')).toEqual([false, 4500]);
    expect(stored('Nasr City')).toEqual([false, 0]);
    expect(stored('Heliopolis')).toEqual([true, 0]);
    expect(stored('Helwan')).toEqual([true, 7000]);

    await e.reload();
    expect(e.row('Maadi')).toEqual(['off', '', '']);
    expect(e.row('Zamalek')).toEqual(['off', '45.00', '']);
    expect(e.row('Nasr City')).toEqual(['off', '', '']);
    expect(e.row('Heliopolis')).toEqual(['on', '0.00', '']);
    expect(e.row('Helwan')).toEqual(['on', '70.00', '']);
  });

  it('an area of the owner’s own that was free is switched off too', async () => {
    const e = await editorOn(area('Maadi', 4500, true), area('My Village', 0, true));
    e.flip('My Village');
    expect(await e.save()).toBe(true);
    expect(e.held.get('My Village')).toMatchObject({ isActive: false, deliveryFee: 0 });
  });

  it('whatever was typed is sent, also on an area that is off; an area nobody touched is not', async () => {
    const e = await editorOn(area('Maadi', 4500, true));
    e.freeOver('Zamalek', '500');
    expect(await e.save()).toBe(true);
    expect([...e.held.keys()].sort()).toEqual(['Maadi', 'Zamalek']);
    expect(e.row('Zamalek')).toEqual(['off', '', '500.00']);
  });
});

describe('"free over" is an amount above 0, or empty', () => {
  it.each(['-500', '0', '0.001'])('%s is refused and the area is named', async bad => {
    const e = await editorOn(area('Maadi', 4500, true));
    e.freeOver('Maadi', bad);
    expect(await e.save()).toBe(false);
    expect(api.apiPut).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error.mock.calls[0][1]).toBe('badAmount|{"count":1,"areas":"Maadi"}');
  });

  it('a price below 0 on an area that is off is refused, not dropped', async () => {
    const e = await editorOn(area('Maadi', 4500, true));
    e.price('Zamalek', '-5'); // typing a price switches the area on
    e.flip('Zamalek');
    expect(await e.save()).toBe(false);
    expect(toast.error.mock.calls[0][1]).toBe('badAmount|{"count":1,"areas":"Zamalek"}');
  });

  it('for all areas at once: refused as well', async () => {
    const e = await editorOn(area('Maadi', 4500, true));
    fireEvent.change(screen.getByLabelText('applyAllGlobalThreshold'), {
      target: { value: '-500' },
    });
    fireEvent.click(screen.getByText('applyAllGlobalThresholdBtn'));
    expect(await e.save()).toBe(false);
    expect(api.apiPut).not.toHaveBeenCalled();
  });

  it('the one-price card: refused, and the card stays with what was typed', async () => {
    await editorWith([]);
    const type = (placeholder: string, value: string) =>
      fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });
    type('firstRunFeePlaceholder', '45');
    type('firstRunFreeOverPlaceholder', '-500');
    await act(async () => void fireEvent.click(screen.getByText('firstRunSave')));
    expect(api.apiPut).not.toHaveBeenCalled();
    expect(toast.error.mock.calls[0][1]).toMatch(/^badAmount/);
    expect(screen.getByDisplayValue('-500')).toBeTruthy();
  });

  it('a 0 the old fault stored shows as empty and is gone after the next save', async () => {
    const e = await editorOn({ ...area('Maadi', 4500, true), freeShippingThreshold: 0 });
    expect(e.row('Maadi')).toEqual(['on', '45.00', '']);
    expect(await e.save()).toBe(true);
    expect(e.held.get('Maadi')!.freeShippingThreshold).toBeNull();
  });

  it('names the areas that charge now although a "free over 0" is stored, with their price, until the next save', async () => {
    const zero = { freeShippingThreshold: 0 };
    const e = await editorOn(
      { ...area('Maadi', 4500, true), ...zero },
      { ...area('Zamalek', 0, true), ...zero }, // free by its price: nothing changed there
      { ...area('Helwan', 3000, false), ...zero }, // closed
      { ...area('Heliopolis', 6000, true), freeShippingThreshold: 50_000 }
    );
    expect(screen.getByRole('status').textContent).toBe(
      'freeOverZero|{"count":1,"areas":"Maadi 45.00 currency"}'
    );
    expect(await e.save()).toBe(true);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('the file import says in plain words what to do with a 0 in that column', async () => {
    await editorWith([area('Maadi', 4500, true)]);
    const errors = [{ row: 1, area: 'Maadi', reason: 'invalid free-shipping threshold' }];
    api.apiFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ data: { valid: [], errors, wouldUpsert: 1 } }),
    });
    await act(async () => {
      fireEvent.change(document.querySelector('input[type="file"]')!, {
        target: { files: [new File(['x'], 'rates.csv')] },
      });
    });
    expect(screen.getByText(/importFreeOver/)).toBeTruthy();
    expect(screen.queryByText(/invalid free-shipping/)).toBeNull();
  });
});
