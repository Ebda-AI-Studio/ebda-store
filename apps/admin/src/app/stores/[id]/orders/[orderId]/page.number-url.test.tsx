// @vitest-environment jsdom
/**
 * Register 11-24 QA: an order opened by its NUMBER showed "Order not found" under a title stuck on "Loading order…".
 * A failed load names the failure in the title, and a number URL is swapped for the canonical id URL once loaded.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

const h = vi.hoisted(() => ({
  apiGet: vi.fn(),
  replace: vi.fn(),
  title: [] as string[],
  param: 'EB-1234',
}));

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'store-1', orderId: h.param }),
  useRouter: () => ({ push: () => {}, replace: h.replace }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('../../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children, title }: { children: ReactNode; title: string }) => {
    h.title.push(title);
    return <div>{children}</div>;
  },
}));
vi.mock('../../../../../lib/api', () => ({
  apiGet: (...a: unknown[]) => h.apiGet(...a),
  apiPut: vi.fn(),
  apiPost: vi.fn(),
  apiFetch: vi.fn(),
}));
vi.mock('../../../../../lib/auth', () => ({ useAuth: () => ({ user: { role: 'store_admin' } }) }));
vi.mock('@/hooks/useFeatures', () => ({
  useFeatures: () => ({ isEnabled: () => false, isLoading: false }),
}));
vi.mock('@/hooks/useConfirm', () => ({ useConfirm: () => vi.fn() }));
vi.mock('./_components/DeliveryCard', () => ({ DeliveryCard: () => null }));
vi.mock('./_components/PaymentCard', () => ({ PaymentCard: () => null }));
vi.mock('./_components/SummaryCard', () => ({ SummaryCard: () => null }));
vi.mock('./_components/ItemsCard', () => ({ ItemsCard: () => null }));
vi.mock('./_components/PlatformCard', () => ({ PlatformCard: () => null }));
vi.mock('./_components/CustomerCard', () => ({ CustomerCard: () => null }));
vi.mock('./_components/NotesCard', () => ({ NotesCard: () => null }));
vi.mock('./_components/ShipmentCard', () => ({ ShipmentCard: () => null }));
vi.mock('./_components/ActionFooter', () => ({ ActionFooter: () => null }));
vi.mock('./_components/OrderInstapayPanel', () => ({ OrderInstapayPanel: () => null }));
vi.mock('./_components/OrderDocumentsCard', () => ({ OrderDocumentsCard: () => null }));
vi.mock('./_components/BackorderPaybackCard', () => ({ BackorderPaybackCard: () => null }));
vi.mock('./_components/OrderCodRiskCard', () => ({ OrderCodRiskCard: () => null }));
vi.mock('./_components/OrderEtaCard', () => ({ OrderEtaCard: () => null }));
vi.mock('../../../../../components/order-timeline/OrderLifecycleTimeline', () => ({
  OrderLifecycleTimeline: () => null,
}));
vi.mock('../../../../../components/ManualRefundModal', () => ({ ManualRefundModal: () => null }));

import { ToastProvider } from '@ebda/ui';
import OrderDetailPage from './page';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  h.title.length = 0;
});

const mount = () =>
  render(
    <ToastProvider>
      <OrderDetailPage />
    </ToastProvider>
  );

describe('order detail opened by number', () => {
  it('a failed load does not leave the title on the loading text', async () => {
    h.apiGet.mockResolvedValue({ data: null, error: { message: 'Order not found' } });
    mount();
    await waitFor(() => expect(h.title[h.title.length - 1]).toBe('loadErrorTitle'));
    expect(h.title[h.title.length - 1]).not.toBe('loading');
  });
  it('replaces the number URL with the canonical id URL', async () => {
    h.apiGet.mockResolvedValue({
      data: { order: { id: 'uuid-1', orderNumber: 'EB-1234', items: [], payments: [] } },
      error: null,
    });
    mount();
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith('/stores/store-1/orders/uuid-1'));
  });
});
