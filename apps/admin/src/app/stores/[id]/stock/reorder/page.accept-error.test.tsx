// @vitest-environment jsdom
/** Register FOUND 2026-12-15: «create purchase order» looked dead. A refusal now stays on the card with its reason. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'store-1' }),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/lib/api', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  apiGet: h.apiGet,
  apiPost: h.apiPost,
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'u1', role: 'store_admin' } }) }));
vi.mock('@/hooks/useFeatures', () => ({
  useFeatures: () => ({ isLoading: false, isEnabled: () => true }),
}));
vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));
vi.mock('@ebda/ui', async importOriginal => ({
  ...(await importOriginal<typeof import('@ebda/ui')>()),
  useToast: () => h.toast,
}));
vi.mock('@/components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import ReorderPage from './page';

const SUGGESTION = {
  id: 'sg1',
  productId: 'p1',
  variantId: null,
  suggestedQty: 12,
  velocity7d: 1,
  urgencyDays: 3,
  supplierId: null,
  reasoningEn: 'Selling fast',
  reasoningAr: null,
  status: 'open',
  product: { id: 'p1', name: 'Test product', nameAr: null, sku: 'T-1' },
  variant: null,
  supplier: null,
  scannedAt: '2026-12-15T06:00:00.000Z',
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('reorder suggestion: create purchase order', () => {
  it('keeps the reason on the card when the order is refused', async () => {
    h.apiGet.mockResolvedValue({
      data: {
        data: [SUGGESTION],
        meta: { total: 1, page: 1, perPage: 20, totalPages: 1 },
        scanAvailable: true,
      },
      error: null,
    });
    h.apiPost.mockResolvedValue({
      data: null,
      error: { code: 'SUPPLIER_REQUIRED', message: 'This product has no supplier yet.' },
    });
    render(<ReorderPage />);
    fireEvent.click(await screen.findByText('card.draftPo'));
    const alert = await screen.findByTestId('draft-po-error');
    expect(alert.textContent).toContain('This product has no supplier yet.');
    expect(h.apiPost).toHaveBeenCalledWith(
      '/api/v1/stores/store-1/stock/reorder-suggestions/sg1/accept',
      {}
    );
  });

  it('removes the card and shows no error when the order is created', async () => {
    h.apiGet.mockResolvedValue({
      data: {
        data: [SUGGESTION],
        meta: { total: 1, page: 1, perPage: 20, totalPages: 1 },
        scanAvailable: true,
      },
      error: null,
    });
    h.apiPost.mockResolvedValue({ data: { poId: 'po1' }, error: null });
    render(<ReorderPage />);
    fireEvent.click(await screen.findByText('card.draftPo'));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalled());
    expect(screen.queryByTestId('draft-po-error')).toBeNull();
  });
});
