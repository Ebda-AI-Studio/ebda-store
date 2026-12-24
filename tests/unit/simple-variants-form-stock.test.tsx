// @vitest-environment jsdom
/**
 * The full sizes page form (SimpleVariantsForm), stock side: a stock goes as a checked change (the number the merchant saw);
 * a refetch (a delete of another size, a failed save) never replaces a number the merchant typed; Save stays off until the
 * refetch is in, so the same body cannot be sent twice; a refused stock keeps the typed number and shows the live one
 * beside it, and the merchant decides.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('next-intl', () => {
  const t = Object.assign(
    (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    { has: () => true, rich: (k: string) => k }
  );
  return { useTranslations: () => t, useLocale: () => 'en' };
});

const api = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  post: vi.fn(),
  del: vi.fn(),
  puts: [] as Array<[string, Record<string, unknown>]>,
}));
vi.mock('../../apps/admin/src/lib/api', () => ({
  apiGet: (...a: unknown[]) => api.get(...a),
  apiPost: (...a: unknown[]) => api.post(...a),
  apiDelete: (...a: unknown[]) => api.del(...a),
  apiPut: (url: string, body: Record<string, unknown>) => {
    api.puts.push([url, body]);
    return api.put(url, body);
  },
}));
vi.mock('../../apps/admin/src/hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../apps/admin/src/components/ImageUpload', () => ({ ImageUpload: () => null }));
vi.mock('../../apps/admin/src/components/ColorField', () => ({ ColorField: () => null }));

import { ToastProvider } from '@ebda/ui';
import { SimpleVariantsForm } from '../../apps/admin/src/app/stores/[id]/products/[productId]/variants/_components/SimpleVariantsForm';

const option = {
  id: 'o1',
  name: 'Size',
  nameAr: null,
  position: 0,
  values: ['S', 'M', 'L'].map((v, i) => ({
    id: `v${v}`,
    value: v,
    valueAr: null,
    swatchHex: null,
    swatchImageUrl: null,
    position: i,
  })),
};
const variant = (id: string, title: string, stock: number) => ({
  id,
  title,
  titleAr: null,
  sku: null,
  barcode: null,
  price: 10000,
  compareAtPrice: null,
  costPrice: null,
  inventory: stock,
  weight: null,
  imageUrl: null,
  isActive: true,
  optionValues: [
    {
      optionId: 'o1',
      optionName: 'Size',
      optionNameAr: null,
      valueId: `v${title}`,
      value: title,
      valueAr: null,
    },
  ],
});
const all = (stock: [number, number, number] = [30, 30, 20]) => [
  variant('a', 'S', stock[0]),
  variant('b', 'M', stock[1]),
  variant('c', 'L', stock[2]),
];
const product = {
  id: 'p',
  name: 'Tee',
  nameAr: null,
  sku: null,
  price: 10000,
  hasVariants: true,
  inventory: 0,
};

function ui(variants: ReturnType<typeof all>, onSaved: () => void | Promise<void>) {
  return (
    <ToastProvider>
      <SimpleVariantsForm
        storeId="s1"
        productId="p"
        product={product}
        options={[option]}
        variants={variants}
        onSaved={onSaved}
      />
    </ToastProvider>
  );
}
const stockInputs = () =>
  Array.from(document.querySelectorAll('input[id^="variant-stock-"]')) as HTMLInputElement[];
const saveButton = () => screen.getByText(/^(save|saving)$/).closest('button') as HTMLButtonElement;

beforeEach(() => {
  api.puts.length = 0;
  api.get.mockImplementation(async (url: string) =>
    url.includes('/admin/stores/')
      ? { data: { store: {} } }
      : { data: { product, options: [option], variants: all() } }
  );
  api.put.mockResolvedValue({ data: {}, error: null });
  api.post.mockResolvedValue({ data: {}, error: null });
  api.del.mockResolvedValue({ data: {}, error: null });
});
afterEach(() => cleanup());

describe('SimpleVariantsForm stock', () => {
  it('deleting another size does not put back the numbers typed on the others', async () => {
    const { rerender } = render(ui(all(), vi.fn()));
    fireEvent.change(stockInputs()[0], { target: { value: '40' } });
    fireEvent.change(stockInputs()[1], { target: { value: '41' } });
    await act(async () => {
      fireEvent.click(screen.getAllByText('removeRow')[2]);
    });
    await waitFor(() => expect(api.del).toHaveBeenCalled());
    // the parent refetches: the server still holds the OLD numbers for S and M
    rerender(ui(all().slice(0, 2), vi.fn()));
    await waitFor(() => expect(stockInputs()).toHaveLength(2));
    expect(stockInputs().map(i => i.value)).toEqual(['40', '41']);
  });

  it('Save stays off until the refetch is in: the same body cannot be sent twice', async () => {
    let release: () => void = () => {};
    const onSaved = vi.fn(() => new Promise<void>(r => (release = r)));
    render(ui(all(), onSaved));
    fireEvent.change(stockInputs()[0], { target: { value: '40' } });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(saveButton().disabled).toBe(true);
    const sent = api.puts.length;
    fireEvent.click(saveButton());
    expect(api.puts.length).toBe(sent);
    await act(async () => release());
    await waitFor(() => expect(saveButton().disabled).toBe(false));
  });

  it('a refused stock (409) keeps the typed number, shows the live one, and "keep mine" compares against it next time', async () => {
    api.put.mockImplementation(async (url: string) =>
      url.endsWith('/variants/a')
        ? {
            data: null,
            error: { code: 'STOCK_CHANGED', message: 'x', status: 409, details: { current: 22 } },
          }
        : { data: {}, error: null }
    );
    render(ui(all(), vi.fn()));
    fireEvent.change(stockInputs()[0], { target: { value: '40' } });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    expect(await screen.findByText(/conflictNow.*"count":22/)).toBeTruthy();
    expect(stockInputs()[0].value).toBe('40');
    fireEvent.click(screen.getByText('keepMine'));
    api.put.mockResolvedValue({ data: {}, error: null });
    api.puts.length = 0;
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await waitFor(() => expect(api.puts.length).toBeGreaterThan(0));
    expect(api.puts.find(([u]) => u.endsWith('/variants/a'))![1]).toMatchObject({
      inventory: 40,
      expectedInventory: 22,
    });
  });

  it('N1: a size with no price of its own is valid: the field may be empty (placeholder = the product price) and Save works, sending null', async () => {
    const own = all();
    (own[0] as { price: number | null }).price = null;
    api.get.mockImplementation(async (url: string) =>
      url.includes('/admin/stores/')
        ? { data: { store: {} } }
        : { data: { product, options: [option], variants: own } }
    );
    render(ui(own, vi.fn()));
    const price = document.querySelector('input[id^="variant-price-"]') as HTMLInputElement;
    expect(price.value).toBe('');
    expect(price.placeholder).toBe('100.00');
    expect(screen.getAllByText(/followsProductPrice.*100\.00/).length).toBeGreaterThan(0);
    expect(saveButton().disabled).toBe(false);
    fireEvent.change(stockInputs()[0], { target: { value: '31' } });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await waitFor(() => expect(api.puts.length).toBeGreaterThan(0));
    const body = api.puts.find(([u]) => u.endsWith('/variants/a'))![1];
    expect(body.price).toBeNull(); // never 0
  });

  it('N3: a size at -3 (backorder) is shown as -3, nothing is sent for it untouched, restocking to 10 compares against -3', async () => {
    const neg = all([-3, 30, 20]);
    api.get.mockImplementation(async (url: string) =>
      url.includes('/admin/stores/')
        ? { data: { store: {} } }
        : { data: { product, options: [option], variants: neg } }
    );
    render(ui(neg, vi.fn()));
    expect(stockInputs()[0].value).toBe('-3');
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await waitFor(() => expect(api.puts.length).toBeGreaterThan(0));
    for (const [, body] of api.puts) expect(body).not.toHaveProperty('inventory');
    api.puts.length = 0;
    fireEvent.change(stockInputs()[0], { target: { value: '10' } });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await waitFor(() => expect(api.puts.length).toBeGreaterThan(0));
    expect(api.puts.find(([u]) => u.endsWith('/variants/a'))![1]).toMatchObject({
      inventory: 10,
      expectedInventory: -3,
    });
  });

  it('n3: after a refusal, typing the first number again is a change compared with the live stock', async () => {
    api.put.mockImplementationOnce(async () => ({
      data: null,
      error: { code: 'STOCK_CHANGED', message: 'x', status: 409, details: { current: 22 } },
    }));
    render(ui(all(), vi.fn()));
    fireEvent.change(stockInputs()[0], { target: { value: '40' } });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await screen.findByText(/conflictNow.*"count":22/);
    fireEvent.change(stockInputs()[0], { target: { value: '30' } });
    api.puts.length = 0;
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await waitFor(() => expect(api.puts.length).toBeGreaterThan(0));
    expect(api.puts.find(([u]) => u.endsWith('/variants/a'))![1]).toMatchObject({
      inventory: 30,
      expectedInventory: 22,
    });
  });

  it('B4: "1,500" is a price of 1500 (150000), unreadable text blocks Save and sends nothing, a truly empty price is null', async () => {
    render(ui(all(), vi.fn()));
    const price = () => document.querySelector('input[id^="variant-price-"]') as HTMLInputElement;
    fireEvent.change(price(), { target: { value: 'abc' } });
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByText(/errorPriceInvalid/)).toBeTruthy();
    api.puts.length = 0;
    fireEvent.click(saveButton());
    expect(api.puts.length).toBe(0);
    fireEvent.change(price(), { target: { value: '1,500' } });
    expect(saveButton().disabled).toBe(false);
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await waitFor(() => expect(api.puts.length).toBeGreaterThan(0));
    expect(api.puts.find(([u]) => u.endsWith('/variants/a'))![1].price).toBe(150000);
    api.puts.length = 0;
    fireEvent.change(price(), { target: { value: '' } });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await waitFor(() => expect(api.puts.length).toBeGreaterThan(0));
    expect(api.puts.find(([u]) => u.endsWith('/variants/a'))![1].price).toBeNull();
  });

  it('B4: unreadable text in a stock blocks Save', async () => {
    render(ui(all(), vi.fn()));
    fireEvent.change(stockInputs()[0], { target: { value: '1,50' } });
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByText(/stockInvalid/)).toBeTruthy();
  });

  it('renaming a size keeps it: the old option value (and so its variant and stock) is not deleted', async () => {
    api.del.mockClear();
    const onSaved = vi.fn();
    render(ui(all(), onSaved));
    const name = document.querySelector('input[id^="variant-name-"]') as HTMLInputElement;
    expect(name.value).toBe('S');
    fireEvent.change(name, { target: { value: 'Small' } });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.del).not.toHaveBeenCalled();
    expect(api.puts.find(([u]) => u.endsWith('/option-values/vS'))![1]).toEqual({ value: 'Small' });
    expect(api.puts.find(([u]) => u.endsWith('/variants/a'))![1]).not.toHaveProperty('inventory');
  });

  it("a size's Arabic name alone is sent", async () => {
    render(ui(all(), vi.fn()));
    const nameAr = document.querySelector('input[id^="variant-name-ar-"]') as HTMLInputElement;
    fireEvent.change(nameAr, { target: { value: 'صغير' } });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await waitFor(() =>
      expect(api.puts.find(([u]) => u.endsWith('/option-values/vS'))?.[1]).toEqual({
        valueAr: 'صغير',
      })
    );
  });

  it('a refused rename removes nothing', async () => {
    api.del.mockClear();
    api.put.mockResolvedValue({ data: null, error: { code: 'X', message: 'no', status: 400 } });
    const onSaved = vi.fn();
    render(ui(all(), onSaved));
    fireEvent.change(document.querySelector('input[id^="variant-name-"]') as HTMLInputElement, {
      target: { value: 'Small' },
    });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.del).not.toHaveBeenCalled();
  });

  it('a size the server refused to remove is not reported as saved', async () => {
    // The option still holds L and no row does, so Save removes it.
    const two = all().slice(0, 2);
    api.get.mockImplementation(async (url: string) =>
      url.includes('/admin/stores/')
        ? { data: { store: {} } }
        : { data: { product, options: [option], variants: two } }
    );
    api.del.mockResolvedValue({ data: null, error: { code: 'X', message: 'no', status: 400 } });
    render(ui(two, vi.fn()));
    await act(async () => {
      fireEvent.click(saveButton());
    });
    expect(await screen.findByText(/partialFailDescription.*"failed":1.*"total":3/)).toBeTruthy();
    expect(screen.queryByText(/savedTitle/)).toBeNull();
  });

  it("clearing a saved size's name blocks Save: it is not a removal", () => {
    render(ui(all(), vi.fn()));
    fireEvent.change(document.querySelector('input[id^="variant-name-"]') as HTMLInputElement, {
      target: { value: '' },
    });
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByText(/errorNameRequired/)).toBeTruthy();
  });

  const names = () =>
    Array.from(document.querySelectorAll('input[id^="variant-name-"]')).filter(
      i => !i.id.startsWith('variant-name-ar-')
    ) as HTMLInputElement[];

  it('a name another size is leaving is taken after it: M to L first, then S to M', async () => {
    const onSaved = vi.fn();
    render(ui(all(), onSaved));
    fireEvent.change(names()[0], { target: { value: 'M' } });
    fireEvent.change(names()[1], { target: { value: 'XL' } });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const renames = api.puts.filter(([u]) => u.includes('/option-values/'));
    expect(renames.map(([u]) => u.split('/').pop())).toEqual(['vM', 'vS']);
  });

  it('two sizes swapping names block Save and send nothing', () => {
    render(ui(all(), vi.fn()));
    fireEvent.change(names()[0], { target: { value: 'M' } });
    fireEvent.change(names()[1], { target: { value: 'S' } });
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByText(/errorNameSwap/)).toBeTruthy();
  });

  it('a saved variant that never had a size name does not block Save', () => {
    const bare = all();
    bare[2].optionValues = [];
    api.get.mockImplementation(async (url: string) =>
      url.includes('/admin/stores/')
        ? { data: { store: {} } }
        : { data: { product, options: [option], variants: bare } }
    );
    render(ui(bare, vi.fn()));
    expect(saveButton().disabled).toBe(false);
  });
});
