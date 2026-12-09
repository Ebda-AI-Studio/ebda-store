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
  it('sends a stock edit as a checked change (the number the merchant saw)', async () => {
    const onSaved = vi.fn();
    render(ui(all(), onSaved));
    fireEvent.change(stockInputs()[0], { target: { value: '40' } });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const body = api.puts.find(([u]) => u.endsWith('/variants/a'))![1];
    expect(body).toMatchObject({ inventory: 40, expectedInventory: 30 });
  });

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

  it('an untouched stock takes the server number on a refetch (a sale)', async () => {
    const { rerender } = render(ui(all(), vi.fn()));
    rerender(ui(all([30, 27, 20]), vi.fn()));
    await waitFor(() => expect(stockInputs()[1].value).toBe('27'));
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
});
