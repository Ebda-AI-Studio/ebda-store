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

async function mountRerender(
  props: Partial<React.ComponentProps<typeof SizesAndOptionsCard>> = {}
) {
  const base = {
    storeId: 's1',
    productId: 'p',
    priceMajor: '100',
    goldPriced: false,
  };
  const view = render(<SizesAndOptionsCard {...base} {...props} />);
  await act(async () => {});
  return {
    rerender: (next: Partial<React.ComponentProps<typeof SizesAndOptionsCard>>) =>
      view.rerender(<SizesAndOptionsCard {...base} {...props} {...next} />),
  };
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

  it('B4: "1,500" is read as 1500 for a stock and for a price; unreadable text is refused and nothing is sent', async () => {
    api.get.mockResolvedValue(answer([10000, 12000, 10000]));
    const { handle } = await mount();
    fireEvent.change(screen.getByLabelText(/stockFor.*"M"/), { target: { value: '1,500' } });
    fireEvent.change(screen.getByLabelText(/priceFor.*"S"/), { target: { value: '1,500' } });
    let res: unknown;
    await act(async () => {
      res = await handle.current!.save();
    });
    expect(res).toEqual({ ok: true });
    expect(api.calls).toEqual([
      ['PUT', '/api/v1/stores/s1/products/p/variants/a', { price: 150000 }],
      [
        'PUT',
        '/api/v1/stores/s1/products/p/variants/b',
        { inventory: 1500, expectedInventory: 30 },
      ],
    ]);
  });

  it('B4: text that is not a number in a size price or stock is refused by validate, never read as empty', async () => {
    api.get.mockResolvedValue(answer([10000, 12000, 10000]));
    const { handle } = await mount();
    fireEvent.change(screen.getByLabelText(/priceFor.*"S"/), { target: { value: 'abc' } });
    expect(JSON.stringify(handle.current!.validate())).toMatch(/priceInvalid/);
    fireEvent.change(screen.getByLabelText(/priceFor.*"S"/), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText(/stockFor.*"M"/), { target: { value: '1,50' } });
    expect(JSON.stringify(handle.current!.validate())).toMatch(/stockInvalid/);
  });

  it('same price for all: the sizes FOLLOW the product. A size with its own price loses it (null), none gets a fixed price', async () => {
    api.get.mockResolvedValue(answer([10000, 12000, 10000]));
    const { handle } = await mount({ priceMajor: '110' });
    // sizes differ, so the box starts unticked and says so
    expect(screen.getByText(/differentNote/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('samePrice'));
    await act(async () => {
      await handle.current!.save({ priceMinor: 11000 });
    });
    expect(api.calls.map(c => [c[1].split('/').pop(), (c[2] as { price: unknown }).price])).toEqual(
      [
        ['a', null],
        ['b', null],
        ['c', null],
      ]
    );
  });

  it('a size with no price of its own is never given one by "same price for all"', async () => {
    const d = answer([10000, 10000, 10000]);
    d.data.variants.forEach(x => ((x as { price: number | null }).price = null));
    api.get.mockResolvedValue(d);
    const { handle } = await mount({ priceMajor: '110' });
    await act(async () => {
      await handle.current!.save({ priceMinor: 11000 });
    });
    expect(api.calls).toEqual([]);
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

  it('a refused stock (a sale meanwhile) keeps the typed number, shows the live one beside it and lets the merchant decide', async () => {
    const { handle } = await mount();
    fireEvent.change(screen.getByLabelText(/stockFor.*"S"/), { target: { value: '0' } });
    api.put.mockResolvedValue({
      data: null,
      error: { code: 'STOCK_CHANGED', message: 'x', status: 409, details: { current: 2 } },
    });
    api.get.mockResolvedValue(answer([10000, 10000, 10000], [2, 30, 20]));
    let res: { ok: boolean; message?: string } = { ok: true };
    await act(async () => {
      res = await handle.current!.save();
    });
    expect(res.ok).toBe(false);
    expect(res.message).toContain('stockChanged');
    expect(res.message).toContain('"names":"S"');
    expect(res.message).not.toMatch(/^saved/i);
    // the typed number is NOT replaced; the live number is shown beside it
    expect(screen.getByLabelText(/stockFor.*"S"/)).toHaveProperty('value', '0');
    expect(screen.getByText(/conflictNow.*"count":2/)).toBeTruthy();
    // "use the current number" takes the live one; "keep mine" would keep 0 and compare against 2
    fireEvent.click(screen.getByText('useCurrent'));
    expect(screen.getByLabelText(/stockFor.*"S"/)).toHaveProperty('value', '2');
    expect(screen.queryByText(/conflictNow/)).toBeNull();
  });

  it('"keep my number" re-bases the save on the live stock, so the next save compares against it', async () => {
    const { handle } = await mount();
    fireEvent.change(screen.getByLabelText(/stockFor.*"S"/), { target: { value: '0' } });
    api.put.mockResolvedValueOnce({
      data: null,
      error: { code: 'STOCK_CHANGED', message: 'x', status: 409, details: { current: 2 } },
    });
    api.get.mockResolvedValue(answer([10000, 10000, 10000], [2, 30, 20]));
    await act(async () => {
      await handle.current!.save();
    });
    fireEvent.click(screen.getByText('keepMine'));
    api.calls.length = 0;
    api.put.mockResolvedValue({ data: {}, error: null });
    await act(async () => {
      await handle.current!.save();
    });
    expect(api.calls).toEqual([
      ['PUT', '/api/v1/stores/s1/products/p/variants/a', { inventory: 0, expectedInventory: 2 }],
    ]);
  });

  it('one refused size never wipes what is typed on the others: saved sizes are marked saved, the message names the rest', async () => {
    const { handle } = await mount();
    fireEvent.change(screen.getByLabelText(/stockFor.*"S"/), { target: { value: '31' } });
    fireEvent.change(screen.getByLabelText(/stockFor.*"M"/), { target: { value: '32' } });
    fireEvent.change(screen.getByLabelText(/stockFor.*"L"/), { target: { value: '33' } });
    api.put.mockImplementation(async (url: string) =>
      url.endsWith('/variants/b')
        ? { data: null, error: { code: 'SERVER', message: 'down', status: 500 } }
        : { data: {}, error: null }
    );
    // what the server holds after: S saved at 31, M untouched, L saved at 33
    api.get.mockResolvedValue(answer([10000, 10000, 10000], [31, 30, 33]));
    let res: { ok: boolean; message?: string } = { ok: true };
    await act(async () => {
      res = await handle.current!.save();
    });
    expect(res.ok).toBe(false);
    expect(res.message).toContain('notSavedNames');
    expect(res.message).toContain('M (down)');
    expect(res.message).toContain('savedNames');
    // all three were tried (L was not left unsent), and M keeps its typed number
    expect(api.calls.map(c => c[1].split('/').pop())).toEqual(['a', 'b', 'c']);
    expect(screen.getByLabelText(/stockFor.*"M"/)).toHaveProperty('value', '32');
    expect(screen.getByLabelText(/stockFor.*"S"/)).toHaveProperty('value', '31');
    // a second save sends only M, against the number the merchant saw
    api.calls.length = 0;
    api.put.mockResolvedValue({ data: {}, error: null });
    await act(async () => {
      await handle.current!.save();
    });
    expect(api.calls).toEqual([
      ['PUT', '/api/v1/stores/s1/products/p/variants/b', { inventory: 32, expectedInventory: 30 }],
    ]);
  });

  it('n2: when the reload after a save fails, what was saved is the new base (a later save compares against it, not the old number)', async () => {
    const { handle } = await mount();
    fireEvent.change(screen.getByLabelText(/stockFor.*"S"/), { target: { value: '31' } });
    api.get.mockResolvedValue({ data: null, error: { code: 'NETWORK', message: 'offline' } });
    await act(async () => {
      expect((await handle.current!.save()).ok).toBe(true);
    });
    // the typed numbers of the others are untouched and S shows what was saved
    expect(screen.getByLabelText(/stockFor.*"S"/)).toHaveProperty('value', '31');
    fireEvent.change(screen.getByLabelText(/stockFor.*"S"/), { target: { value: '35' } });
    api.calls.length = 0;
    await act(async () => {
      await handle.current!.save();
    });
    expect(api.calls).toEqual([
      ['PUT', '/api/v1/stores/s1/products/p/variants/a', { inventory: 35, expectedInventory: 31 }],
    ]);
  });

  it('n3: after a conflict, typing the first number again is a change compared with the live stock', async () => {
    const { handle } = await mount();
    fireEvent.change(screen.getByLabelText(/stockFor.*"S"/), { target: { value: '40' } });
    api.put.mockResolvedValueOnce({
      data: null,
      error: { code: 'STOCK_CHANGED', message: 'x', status: 409, details: { current: 22 } },
    });
    api.get.mockResolvedValue(answer([10000, 10000, 10000], [22, 30, 20]));
    await act(async () => {
      await handle.current!.save();
    });
    fireEvent.change(screen.getByLabelText(/stockFor.*"S"/), { target: { value: '30' } });
    api.calls.length = 0;
    api.put.mockResolvedValue({ data: {}, error: null });
    await act(async () => {
      await handle.current!.save();
    });
    expect(api.calls).toEqual([
      ['PUT', '/api/v1/stores/s1/products/p/variants/a', { inventory: 30, expectedInventory: 22 }],
    ]);
  });

  it('N3: a size at -3 (backorder) shows -3, saves nothing untouched, and restocking to 10 compares against -3', async () => {
    const d = answer([10000, 10000, 10000], [-3, 30, 20]);
    api.get.mockResolvedValue(d);
    const { handle } = await mount();
    expect(screen.getByLabelText(/stockFor.*"S"/)).toHaveProperty('value', '-3');
    expect(handle.current!.validate()).toBeNull();
    await act(async () => {
      await handle.current!.save();
    });
    expect(api.calls).toEqual([]);
    fireEvent.change(screen.getByLabelText(/stockFor.*"S"/), { target: { value: '10' } });
    await act(async () => {
      await handle.current!.save();
    });
    expect(api.calls).toEqual([
      ['PUT', '/api/v1/stores/s1/products/p/variants/a', { inventory: 10, expectedInventory: -3 }],
    ]);
  });

  it('N4: with the box off, a size that follows the product shows the product price typed on the page, at once', async () => {
    const d = answer([10000, 12000, 10000]);
    (d.data.variants[0] as { price: number | null }).price = null;
    api.get.mockResolvedValue(d);
    const { rerender } = await mountRerender({ priceMajor: '100' });
    expect(screen.getByLabelText(/priceFor.*"S"/)).toHaveProperty('value', '100');
    rerender({ priceMajor: '110' });
    expect(screen.getByLabelText(/priceFor.*"S"/)).toHaveProperty('value', '110');
    // the size with its own price keeps it
    expect(screen.getByLabelText(/priceFor.*"M"/)).toHaveProperty('value', '120.00');
  });

  it('m2: says beside the box, before saving, that a size loses its old struck-through price', async () => {
    const d = answer([12000, 10000, 10000]);
    (d.data.variants[0] as { compareAtPrice: number | null }).compareAtPrice = 15000;
    api.get.mockResolvedValue(d);
    await mount({ priceMajor: '100' });
    // the box is off (S differs); typing a new price for S would clear the old one
    fireEvent.change(screen.getByLabelText(/priceFor.*"S"/), { target: { value: '110' } });
    expect(screen.getByText('compareAtCleared')).toBeTruthy();
  });

  it('says whether it is loaded and refuses nothing silently: status and validate', async () => {
    api.get.mockReturnValue(new Promise(() => {}));
    const handle = createRef<SizesCardHandle>();
    render(
      <SizesAndOptionsCard
        ref={handle}
        storeId="s1"
        productId="p"
        priceMajor="100"
        goldPriced={false}
      />
    );
    expect(handle.current!.status()).toBe('loading');
    cleanup();
    api.get.mockResolvedValue({ data: null, error: { code: 'X', message: 'x' } });
    const h2 = createRef<SizesCardHandle>();
    render(
      <SizesAndOptionsCard
        ref={h2}
        storeId="s1"
        productId="p"
        priceMajor="100"
        goldPriced={false}
      />
    );
    await act(async () => {});
    expect(h2.current!.status()).toBe('failed');
  });

  it('marks a switched-off size', async () => {
    const d = answer();
    (d.data.variants[2] as { isActive: boolean }).isActive = false;
    api.get.mockResolvedValue(d);
    await mount();
    expect(screen.getAllByText('off')).toHaveLength(1);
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

  it('an empty price is refused by validate(), before the page writes anything', async () => {
    api.get.mockResolvedValue(answer([10000, 12000, 15000]));
    const { handle } = await mount();
    fireEvent.change(screen.getByLabelText(/priceFor.*"M"/), { target: { value: '' } });
    expect(handle.current!.validate()).toContain('priceInvalid');
    expect(api.calls).toEqual([]);
  });
});
