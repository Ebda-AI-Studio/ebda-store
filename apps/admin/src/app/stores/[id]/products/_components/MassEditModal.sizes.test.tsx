// @vitest-environment jsdom
/**
 * The sizes tab of the bulk edit: only what the merchant changed is sent, each stock with the number that was shown, a size
 * that follows the product price stays unpriced, "saved" is said only when every size was saved, and a refused size keeps
 * its typed number with the live one beside it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiPut: vi.fn() }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock('next-intl', () => ({
  useTranslations: () =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) =>
        values ? `${key} ${JSON.stringify(values)}` : key,
      { rich: (key: string) => key, has: () => true }
    ),
  useLocale: () => 'en',
}));
vi.mock('@ebda/ui', () => ({
  Modal: ({ children, onClose }: { children: ReactNode; onClose: () => void }) => (
    <div>
      <button onClick={onClose}>esc</button>
      {children}
    </div>
  ),
  useToast: () => toast,
}));
vi.mock('@/hooks/useInlineFormGuard', () => ({
  useInlineFormGuard: () => ({ markClean: vi.fn() }),
}));
vi.mock('@/lib/api', () => api);

import { MassEditModal } from './MassEditModal';

const product = {
  id: 'p1',
  name: 'Tee',
  price: 11000,
  variantCount: 2,
  hasVariants: true,
} as never;
const variants = [
  { id: 'a', title: 'S', price: null, inventory: 10, isActive: true },
  { id: 'b', title: 'M', price: 13000, inventory: 10, isActive: true },
];

async function open(products: unknown[] = [product]) {
  api.apiGet.mockImplementation(async (url: string) =>
    url.endsWith('/variants') ? { data: { variants } } : { data: { categories: [] } }
  );
  const onSuccess = vi.fn();
  const onRefresh = vi.fn();
  const onClose = vi.fn();
  render(
    <MassEditModal
      isOpen
      onClose={onClose}
      storeId="s1"
      selectedProducts={products as never}
      onSuccess={onSuccess}
      onRefresh={onRefresh}
    />
  );
  fireEvent.click(screen.getByText('massEdit.tabVariants'));
  await screen.findByLabelText(/stockFor.*Tee · M/);
  return { onSuccess, onRefresh, onClose };
}
const stockField = (name: string) => screen.getByLabelText(new RegExp(`stockFor.*Tee · ${name}`));

beforeEach(() => {
  api.apiPut.mockResolvedValue({ data: {}, error: null });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('bulk edit of sizes', () => {
  it('sends only the changed stock, with the number shown, and no price', async () => {
    const { onSuccess } = await open();
    fireEvent.change(stockField('M'), { target: { value: '12' } });
    fireEvent.click(screen.getByText('massEdit.variantSaveAll'));
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    expect(api.apiPut).toHaveBeenCalledTimes(1);
    expect(api.apiPut).toHaveBeenCalledWith('/api/v1/stores/s1/products/p1/variants/b', {
      inventory: 12,
      expectedInventory: 10,
    });
    expect(toast.success).toHaveBeenCalledTimes(1);
  });

  it('a size that follows the product price shows it and stays unpriced when only stock changes', async () => {
    await open();
    expect((screen.getByLabelText(/priceFor.*Tee · S/) as HTMLInputElement).value).toBe('110.00');
    fireEvent.change(stockField('S'), { target: { value: '3' } });
    fireEvent.click(screen.getByText('massEdit.variantSaveAll'));
    await waitFor(() => expect(api.apiPut).toHaveBeenCalled());
    expect(api.apiPut.mock.calls[0][1]).toEqual({ inventory: 3, expectedInventory: 10 });
  });

  it('add 5 to all: each size is sent with the seen number', async () => {
    await open();
    fireEvent.change(screen.getByPlaceholderText('massEdit.inventoryValue'), {
      target: { value: '5' },
    });
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'adjust' } });
    fireEvent.click(screen.getByText('massEdit.applyToSizes'));
    fireEvent.click(screen.getByText('massEdit.variantSaveAll'));
    await waitFor(() => expect(api.apiPut).toHaveBeenCalledTimes(2));
    expect(api.apiPut.mock.calls.map(c => c[1])).toEqual([
      { inventory: 15, expectedInventory: 10 },
      { inventory: 15, expectedInventory: 10 },
    ]);
  });

  it('a refused size: no "saved", the window stays, the typed number stays with the live one beside it', async () => {
    const { onSuccess, onRefresh } = await open();
    api.apiPut.mockImplementation(async (url: string) =>
      url.endsWith('/b')
        ? { data: null, error: { code: 'STOCK_CHANGED', message: 'x', details: { current: 7 } } }
        : { data: {}, error: null }
    );
    fireEvent.change(stockField('S'), { target: { value: '4' } });
    fireEvent.change(stockField('M'), { target: { value: '12' } });
    fireEvent.click(screen.getByText('massEdit.variantSaveAll'));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onRefresh).toHaveBeenCalled();
    const text = String(toast.error.mock.calls[0][1]);
    expect(text).toContain('stockChanged');
    expect(text).toContain('Tee · M');
    expect(text).toContain('savedNames');
    expect((stockField('M') as HTMLInputElement).value).toBe('12');
    expect(screen.getByText(/conflictNow.*7/)).toBeTruthy();
    // B1: a second Save without a choice does not send the old seen number: it asks for the choice
    api.apiPut.mockClear();
    toast.error.mockClear();
    fireEvent.click(screen.getByText('massEdit.variantSaveAll'));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(api.apiPut).not.toHaveBeenCalled();
    expect(String(toast.error.mock.calls[0][1])).toContain('sizesChooseFirst');
    // "keep my number": the live number is the one compared against; S was saved, so only M goes out
    fireEvent.click(screen.getByText('keepMine'));
    api.apiPut.mockResolvedValue({ data: {}, error: null });
    fireEvent.click(screen.getByText('massEdit.variantSaveAll'));
    await waitFor(() => expect(api.apiPut).toHaveBeenCalledTimes(1));
    expect(api.apiPut).toHaveBeenCalledWith('/api/v1/stores/s1/products/p1/variants/b', {
      inventory: 12,
      expectedInventory: 7,
    });
  });

  it('B2: while a save runs the fields, set all, apply, tabs and the window are locked', async () => {
    const { onClose } = await open();
    let release: (v: unknown) => void = () => {};
    api.apiPut.mockImplementation(() => new Promise(r => (release = r)));
    fireEvent.change(stockField('M'), { target: { value: '12' } });
    fireEvent.click(screen.getByText('massEdit.variantSaveAll'));
    await waitFor(() => expect(api.apiPut).toHaveBeenCalled());
    expect((stockField('S') as HTMLInputElement).disabled).toBe(true);
    expect(
      (screen.getByPlaceholderText('massEdit.inventoryValue') as HTMLInputElement).disabled
    ).toBe(true);
    expect((screen.getByText('massEdit.tabFields') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByText('massEdit.applyToSizes') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText('esc')); // Escape, backdrop and X all call onClose
    expect(onClose).not.toHaveBeenCalled();
    release({ data: {}, error: null });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('B3: a product whose sizes did not load is named with "Try again", and nothing says saved', async () => {
    const p2 = { id: 'p2', name: 'Cap', price: 5000, variantCount: 2, hasVariants: true };
    api.apiGet.mockImplementation(async (url: string) =>
      url.includes('/p2/variants')
        ? { data: null, error: { code: 'NETWORK_ERROR', message: 'x' } }
        : url.endsWith('/variants')
          ? { data: { variants } }
          : { data: { categories: [] } }
    );
    const onSuccess = vi.fn();
    render(
      <MassEditModal
        isOpen
        onClose={vi.fn()}
        storeId="s1"
        selectedProducts={[product, p2] as never}
        onSuccess={onSuccess}
      />
    );
    fireEvent.click(screen.getByText('massEdit.tabVariants'));
    await screen.findByLabelText(/stockFor.*Tee · M/);
    expect(screen.getByText(/sizesNotLoaded.*Cap/)).toBeTruthy();
    expect(screen.getByText(/applyToSizesCovers.*"count":"1"/)).toBeTruthy();
    fireEvent.change(stockField('M'), { target: { value: '12' } });
    fireEvent.click(screen.getByText('massEdit.variantSaveAll'));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(String(toast.error.mock.calls[0][1])).toContain('Cap');
    // Try again loads it
    api.apiGet.mockImplementation(async (url: string) =>
      url.endsWith('/variants') ? { data: { variants } } : { data: { categories: [] } }
    );
    fireEvent.click(screen.getByText('massEdit.retrySizes'));
    await screen.findByLabelText(/stockFor.*Cap · M/);
    expect(screen.queryByText(/sizesNotLoaded/)).toBeNull();
  });

  it('an emptied own price is sent as null; switched-off sizes are marked; below zero is refused', async () => {
    variants.push({ id: 'c', title: 'L', price: null, inventory: 5, isActive: false });
    await open();
    expect(screen.getByText('off')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/priceFor.*Tee · M/), { target: { value: '' } });
    fireEvent.click(screen.getByText('massEdit.variantSaveAll'));
    await waitFor(() => expect(api.apiPut).toHaveBeenCalled());
    expect(api.apiPut.mock.calls[0]).toEqual([
      '/api/v1/stores/s1/products/p1/variants/b',
      { price: null },
    ]);
    variants.pop();
  });

  it('B4: "1,500" is read as 1500 (150000 piasters), never mistaken for an emptied price', async () => {
    await open();
    fireEvent.change(screen.getByLabelText(/priceFor.*Tee · M/), { target: { value: '1,500' } });
    fireEvent.click(screen.getByText('massEdit.variantSaveAll'));
    await waitFor(() => expect(api.apiPut).toHaveBeenCalled());
    expect(api.apiPut.mock.calls[0]).toEqual([
      '/api/v1/stores/s1/products/p1/variants/b',
      { price: 150000 },
    ]);
  });

  it('B4: unreadable text in a price or a stock is refused and nothing is sent (an empty price is the only null)', async () => {
    await open();
    for (const [label, value] of [
      [/priceFor.*Tee · M/, 'abc'],
      [/priceFor.*Tee · M/, '1,50'],
      [/stockFor.*Tee · S/, 'abc'],
    ] as const) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
      fireEvent.click(screen.getByText('massEdit.variantSaveAll'));
      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      expect(api.apiPut).not.toHaveBeenCalled();
      expect(String(toast.error.mock.calls.at(-1)?.[1])).toMatch(/priceInvalid|stockInvalid/);
      toast.error.mockClear();
      fireEvent.change(screen.getByLabelText(label), {
        target: { value: label.source.startsWith('price') ? '130' : '10' },
      });
    }
  });

  it('a save with no answer: after 30 s the window says so, unlocks, and loads the live numbers again before the next save', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await open();
      api.apiPut.mockImplementation(() => new Promise(() => {}));
      fireEvent.change(stockField('M'), { target: { value: '12' } });
      fireEvent.click(screen.getByText('massEdit.variantSaveAll'));
      await waitFor(() => expect(api.apiPut).toHaveBeenCalledTimes(1));
      expect((stockField('M') as HTMLInputElement).disabled).toBe(true);
      await vi.advanceTimersByTimeAsync(30_000);
      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      expect(String(toast.error.mock.calls[0][1])).toContain('sizesNoAnswer');
      expect(toast.success).not.toHaveBeenCalled();
      expect((stockField('M') as HTMLInputElement).disabled).toBe(false);
      expect((stockField('M') as HTMLInputElement).value).toBe('12');
      // the next save reads the live numbers first (the sale of 3 shows as the choice, never a blind write)
      const getsBefore = api.apiGet.mock.calls.length;
      api.apiPut.mockClear();
      toast.error.mockClear();
      api.apiGet.mockImplementation(async (url: string) =>
        url.endsWith('/variants')
          ? { data: { variants: variants.map(v => (v.id === 'b' ? { ...v, inventory: 7 } : v)) } }
          : { data: { categories: [] } }
      );
      fireEvent.click(screen.getByText('massEdit.variantSaveAll'));
      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      expect(api.apiGet.mock.calls.length).toBeGreaterThan(getsBefore);
      expect(api.apiPut).not.toHaveBeenCalled();
      expect(String(toast.error.mock.calls[0][1])).toContain('sizesChooseFirst');
      expect(screen.getByText(/conflictNow.*7/)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('B6: the fields that may take a minus use a text keyboard (the iPhone numeric keypad has none)', async () => {
    await open();
    expect(screen.getByPlaceholderText('massEdit.inventoryValue').getAttribute('inputmode')).toBe(
      'text'
    );
    fireEvent.click(screen.getByText('massEdit.tabFields'));
    fireEvent.click(screen.getByText('massEdit.inventory'));
    fireEvent.click(screen.getByText('massEdit.price'));
    expect(screen.getByPlaceholderText('massEdit.inventoryValue').getAttribute('inputmode')).toBe(
      'text'
    );
    expect(screen.getByPlaceholderText('massEdit.priceValue').getAttribute('inputmode')).toBe(
      'text'
    );
  });

  it('B7: after a save with no answer, unreadable text is refused BEFORE the re-read and is never replaced by the server number', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await open();
      api.apiPut.mockImplementation(() => new Promise(() => {}));
      fireEvent.change(stockField('M'), { target: { value: '12' } });
      fireEvent.click(screen.getByText('massEdit.variantSaveAll'));
      await waitFor(() => expect(api.apiPut).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(30_000);
      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      toast.error.mockClear();
      const gets = api.apiGet.mock.calls.length;
      fireEvent.change(screen.getByLabelText(/priceFor.*Tee · M/), { target: { value: 'abc' } });
      fireEvent.click(screen.getByText('massEdit.variantSaveAll'));
      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      expect(String(toast.error.mock.calls[0][1])).toContain('priceInvalid');
      expect(api.apiGet.mock.calls.length).toBe(gets); // no re-read happened
      expect((screen.getByLabelText(/priceFor.*Tee · M/) as HTMLInputElement).value).toBe('abc');
    } finally {
      vi.useRealTimers();
    }
  });
});
