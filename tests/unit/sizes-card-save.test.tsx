// @vitest-environment jsdom
/**
 * The "Sizes and options" card on the product page: it lists every size, saves only what changed through the page's one Save
 * (the handle), sends stock as a checked change, stores a moved order, never deletes or regenerates, and shows nothing for a
 * product without sizes. A gold-priced product shows no price field and gets no price written.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';

vi.mock('next-intl', () => {
  const t = Object.assign(
    (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    { has: () => true }
  );
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('next/link', () => ({
  default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));

const api = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  calls: [] as Array<[string, string, unknown]>,
}));
vi.mock('../../apps/admin/src/lib/api', () => ({
  apiGet: (...a: unknown[]) => api.get(...a),
  apiPut: (...a: unknown[]) => {
    api.calls.push(['PUT', a[0] as string, a[1]]);
    return api.put(...a);
  },
  apiPost: () => {
    throw new Error('the card must never POST');
  },
  apiDelete: () => {
    throw new Error('the card must never DELETE');
  },
}));

import {
  SizesAndOptionsCard,
  type SizesCardHandle,
} from '../../apps/admin/src/app/stores/[id]/products/[productId]/edit/_components/SizesAndOptionsCard';

const opt = {
  id: 'o1',
  name: 'Size',
  nameAr: null,
  position: 0,
  values: [
    { id: 'vS', value: 'S', valueAr: null, position: 0 },
    { id: 'vM', value: 'M', valueAr: null, position: 1 },
    { id: 'vL', value: 'L', valueAr: null, position: 2 },
  ],
};
const v = (id: string, title: string, valueId: string, price: number, inventory: number) => ({
  id,
  title,
  titleAr: null,
  sku: null,
  barcode: null,
  price,
  compareAtPrice: null,
  costPrice: null,
  inventory,
  weight: null,
  imageUrl: null,
  isActive: true,
  optionValues: [
    {
      optionId: 'o1',
      optionName: 'Size',
      optionNameAr: null,
      valueId,
      value: title,
      valueAr: null,
    },
  ],
});
const answer = (prices = [10000, 10000, 10000], stock = [30, 30, 20]) => ({
  data: {
    product: {
      id: 'p',
      name: 'Tee',
      nameAr: null,
      sku: null,
      price: 10000,
      hasVariants: true,
      inventory: 4,
    },
    options: [opt],
    variants: [
      v('a', 'S', 'vS', prices[0], stock[0]),
      v('b', 'M', 'vM', prices[1], stock[1]),
      v('c', 'L', 'vL', prices[2], stock[2]),
    ],
  },
  error: null,
});

async function mount(props: Partial<React.ComponentProps<typeof SizesAndOptionsCard>> = {}) {
  const handle = createRef<SizesCardHandle>();
  const onSummary = vi.fn();
  const onDirtyChange = vi.fn();
  render(
    <SizesAndOptionsCard
      ref={handle}
      storeId="s1"
      productId="p"
      priceMajor="100"
      goldPriced={false}
      onSummary={onSummary}
      onDirtyChange={onDirtyChange}
      {...props}
    />
  );
  await act(async () => {});
  return { handle, onSummary, onDirtyChange };
}

beforeEach(() => {
  api.calls.length = 0;
  api.get.mockResolvedValue(answer());
  api.put.mockResolvedValue({ data: {}, error: null });
});
afterEach(() => cleanup());

describe('SizesAndOptionsCard', () => {
  it('lists every size with its price and stock, and reports count and the summed stock', async () => {
    const { onSummary } = await mount();
    expect(screen.getByLabelText(/stockFor.*"S"/)).toHaveProperty('value', '30');
    expect(screen.getByLabelText(/stockFor.*"L"/)).toHaveProperty('value', '20');
    expect(onSummary).toHaveBeenLastCalledWith({ count: 3, stock: 80 });
    expect(screen.getByRole('link').getAttribute('href')).toBe('/stores/s1/products/p/variants');
  });

  it('renders nothing for a product without sizes', async () => {
    api.get.mockResolvedValue({
      data: { ...answer().data, options: [], variants: [] },
      error: null,
    });
    const { onSummary } = await mount();
    expect(screen.queryByTestId('sizes-card')).toBeNull();
    expect(onSummary).toHaveBeenLastCalledWith(null);
  });

  it('saves one edited stock as a checked change, and nothing else: no create, delete or regenerate', async () => {
    const { handle } = await mount();
    fireEvent.change(screen.getByLabelText(/stockFor.*"M"/), { target: { value: '35' } });
    let res: unknown;
    await act(async () => {
      res = await handle.current!.save();
    });
    expect(res).toEqual({ ok: true });
    expect(api.calls).toEqual([
      ['PUT', '/api/v1/stores/s1/products/p/variants/b', { inventory: 35, expectedInventory: 30 }],
    ]);
  });

  it('same price for all: the page price goes to every size that has another one', async () => {
    api.get.mockResolvedValue(answer([10000, 12000, 10000]));
    const { handle } = await mount({ priceMajor: '110' });
    // sizes differ, so the box starts unticked and says so
    expect(screen.getByText(/differentNote/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('samePrice'));
    await act(async () => {
      await handle.current!.save();
    });
    expect(api.calls.map(c => [c[1].split('/').pop(), (c[2] as { price: number }).price])).toEqual([
      ['a', 11000],
      ['b', 11000],
      ['c', 11000],
    ]);
  });

  it('a moved size is stored as an order and nothing is created', async () => {
    const { handle, onDirtyChange } = await mount();
    fireEvent.click(screen.getByLabelText(/moveUp.*"L"/));
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    await act(async () => {
      await handle.current!.save();
    });
    expect(api.calls).toEqual([
      [
        'PUT',
        '/api/v1/stores/s1/products/p/options/o1/values/reorder',
        { ids: ['vS', 'vL', 'vM'] },
      ],
    ]);
  });

  it('a refused stock (a sale meanwhile) says so and shows the numbers as they are now', async () => {
    const { handle } = await mount();
    fireEvent.change(screen.getByLabelText(/stockFor.*"S"/), { target: { value: '0' } });
    api.put.mockResolvedValue({
      data: null,
      error: { code: 'STOCK_CHANGED', message: 'x', status: 409 },
    });
    api.get.mockResolvedValue(answer([10000, 10000, 10000], [2, 30, 20]));
    let res: { ok: boolean; message?: string } = { ok: true };
    await act(async () => {
      res = await handle.current!.save();
    });
    expect(res).toEqual({ ok: false, message: 'stockChanged' });
    expect(screen.getByLabelText(/stockFor.*"S"/)).toHaveProperty('value', '2');
  });

  it('a gold-priced product shows no price field and never gets a price written', async () => {
    const { handle } = await mount({ goldPriced: true });
    expect(screen.queryByLabelText(/priceFor/)).toBeNull();
    expect(screen.queryByLabelText('samePrice')).toBeNull();
    fireEvent.change(screen.getByLabelText(/stockFor.*"S"/), { target: { value: '31' } });
    await act(async () => {
      await handle.current!.save();
    });
    expect(api.calls).toEqual([
      ['PUT', '/api/v1/stores/s1/products/p/variants/a', { inventory: 31, expectedInventory: 30 }],
    ]);
  });

  it('refuses an empty price before anything is sent', async () => {
    api.get.mockResolvedValue(answer([10000, 12000, 15000]));
    const { handle } = await mount();
    fireEvent.change(screen.getByLabelText(/priceFor.*"M"/), { target: { value: '' } });
    let res: { ok: boolean } = { ok: true };
    await act(async () => {
      res = await handle.current!.save();
    });
    expect(res.ok).toBe(false);
    expect(api.calls).toEqual([]);
  });
});
