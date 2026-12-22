// @vitest-environment jsdom
/**
 * Removing stock from a warehouse: the minus sign is typed first. A number field read with `parseInt(...) || 0` turns a lone
 * "-" into 0, so the merchant who types "-5" adds 5.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiPost } = vi.hoisted(() => ({ apiPost: vi.fn(async () => ({ data: {}, error: null })) }));

vi.mock('next/navigation', () => ({ useParams: () => ({ id: 's1', warehouseId: 'w1' }) }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('../../apps/admin/src/i18n/useT', () => ({ useT: () => (k: string) => k }));
vi.mock('../../apps/admin/src/components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../apps/admin/src/hooks/useFeatures', () => ({
  useFeatures: () => ({ isEnabled: () => false }),
}));
const row = {
  id: 'r1',
  productId: 'p1',
  productName: 'Tee',
  productNameAr: null,
  productSku: 'T',
  variantId: null,
  variantTitle: null,
  variantSku: null,
  quantity: 20,
};
vi.mock('../../apps/admin/src/lib/api', () => ({
  apiGet: async (url: string) =>
    url.includes('/stock')
      ? { data: { rows: [row], total: 1 }, error: null }
      : { data: { warehouse: { id: 'w1', name: 'Main', code: 'M', totalUnits: 20 } }, error: null },
  apiPost,
  apiPut: vi.fn(async () => ({ data: {}, error: null })),
}));

import { ToastProvider } from '@ebda/ui';
import Page from '../../apps/admin/src/app/stores/[id]/stock/warehouses/[warehouseId]/page';

afterEach(() => {
  cleanup();
  apiPost.mockClear();
});

async function openAdjust() {
  render(
    <ToastProvider>
      <Page />
    </ToastProvider>
  );
  fireEvent.click((await screen.findAllByText('adjust'))[0]!);
  return screen.getByPlaceholderText('deltaExample') as HTMLInputElement;
}

describe('warehouse stock adjustment', () => {
  it('a minus typed first stays in the field and removes stock', async () => {
    const field = await openAdjust();
    fireEvent.change(field, { target: { value: '-' } });
    expect(field.value).toBe('-');
    fireEvent.change(field, { target: { value: '-5' } });
    fireEvent.click(screen.getByText('applyAdjust'));
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    expect(apiPost.mock.calls[0]).toEqual([
      '/api/v1/stores/s1/warehouses/w1/stock/adjust',
      { productId: 'p1', variantId: null, delta: -5, reason: undefined },
    ]);
  });

  it('text that is not a whole number sends nothing', async () => {
    const field = await openAdjust();
    fireEvent.change(field, { target: { value: '-' } });
    fireEvent.click(screen.getByText('applyAdjust'));
    expect((await screen.findAllByText('invalidDelta')).length).toBeGreaterThan(0);
    expect(apiPost).not.toHaveBeenCalled();
  });
});
