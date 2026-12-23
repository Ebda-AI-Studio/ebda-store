// @vitest-environment jsdom
/** Label picker: a refused product list is handed to the tab as an error, not as "no products" (row 4204). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { DEFAULT_LABEL_SETTINGS } from '@ebda/shared';

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiPut: vi.fn() }));
vi.mock('../../../../../lib/api', () => api);

import { useLabels } from './useLabels';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const item = {
  id: 'p1',
  kind: 'product',
  productId: 'p1',
  productSlug: 'shirt',
  name: 'Shirt',
  nameAr: null,
  variantTitle: null,
  variantTitleAr: null,
  priceMinor: 25000,
  barcode: null,
};

describe('useLabels: the product list', () => {
  it('keeps the error, drops the rows of the previous search, and clears on a reload', async () => {
    let refused = false;
    api.apiGet.mockImplementation(async (url: string) => {
      if (url.includes('/barcodes/settings'))
        return {
          data: { settings: DEFAULT_LABEL_SETTINGS, slug: 'demo', domain: null },
          error: null,
        };
      if (url.includes('/barcodes/items'))
        return refused
          ? { data: null, error: { status: 429, message: 'slow down' } }
          : { data: { items: [item], nextCursor: null }, error: null };
      return { data: null, error: null };
    });
    const { result } = renderHook(() => useLabels('s1'));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    expect(result.current.itemsError).toBeNull();

    refused = true;
    act(() => result.current.setSearch('hat'));
    await waitFor(() => expect(result.current.itemsError).toBe('slow down'));
    expect(result.current.items).toEqual([]);

    refused = false;
    await act(async () => {
      await result.current.reloadItems();
    });
    expect(result.current.itemsError).toBeNull();
    expect(result.current.items).toHaveLength(1);
  });
});
