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
  Modal: ({ children }: { children: ReactNode }) => <div>{children}</div>,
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

async function open() {
  api.apiGet.mockImplementation(async (url: string) =>
    url.endsWith('/variants') ? { data: { variants } } : { data: { categories: [] } }
  );
  const onSuccess = vi.fn();
  const onRefresh = vi.fn();
  render(
    <MassEditModal
      isOpen
      onClose={vi.fn()}
      storeId="s1"
      selectedProducts={[product]}
      onSuccess={onSuccess}
      onRefresh={onRefresh}
    />
  );
  fireEvent.click(screen.getByText('massEdit.tabVariants'));
  await screen.findByLabelText(/stockFor.*Tee · M/);
  return { onSuccess, onRefresh };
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
    fireEvent.click(screen.getByText('massEdit.applyToSizes')); // a double press adds nothing more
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
    // S was saved: it is the new base now, so saving again sends only M, against the number it saw
    api.apiPut.mockClear();
    fireEvent.click(screen.getByText('massEdit.variantSaveAll'));
    await waitFor(() => expect(api.apiPut).toHaveBeenCalledTimes(1));
    expect(api.apiPut.mock.calls[0][0]).toContain('/variants/b');
  });
});
