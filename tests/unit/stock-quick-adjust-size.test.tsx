// @vitest-environment jsdom
/**
 * "Quick adjust" on the inventory list opens the adjustment form with the PRODUCT's total stock. On a product with sizes that
 * total is not the stock of any one size, so picking a size must not leave it in the quantity box: saving would write the whole
 * product's stock into that size.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('next-intl', () => {
  const t = Object.assign(
    (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    { has: () => true, rich: (k: string) => k }
  );
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('next/navigation', () => {
  const params = { id: 's1' };
  const search = new URLSearchParams('productId=p&newQty=15');
  const router = { push: () => {}, refresh: () => {} };
  return {
    useParams: () => params,
    useRouter: () => router,
    useSearchParams: () => search,
    usePathname: () => '/stores/s1/stock/adjustments/new',
  };
});
vi.mock('../../apps/admin/src/lib/api', () => ({
  apiGet: async (url: string) =>
    url.includes('?limit=')
      ? { data: { products: [{ id: 'p', name: 'Tee', sku: null, inventory: 0 }] } }
      : {
          data: {
            product: {
              variants: [
                { id: 'v1', title: 'S', sku: null, inventory: 5 },
                { id: 'v2', title: 'M', sku: null, inventory: 10 },
              ],
            },
          },
        },
  apiPost: vi.fn(),
}));
vi.mock('../../apps/admin/src/hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../apps/admin/src/components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../apps/admin/src/components/HelpTip', () => ({ HelpTip: () => null }));

import NewStockAdjustmentPage from '../../apps/admin/src/app/stores/[id]/stock/adjustments/new/page';

afterEach(() => cleanup());

describe('quick adjust on a product with sizes', () => {
  it("picking a size does not leave the product's total in the quantity box", async () => {
    render(<NewStockAdjustmentPage />);
    const pickers = await screen.findAllByLabelText('selectVariant');
    await act(async () => {
      fireEvent.change(pickers[0], { target: { value: 'v1' } });
    });
    const quantities = Array.from(
      document.querySelectorAll('input[type="number"]')
    ) as HTMLInputElement[];
    expect(quantities.length).toBeGreaterThan(0);
    for (const q of quantities) expect(q.value).not.toBe('15');
  });
});
