// @vitest-environment jsdom
/**
 * Marking a COD order delivered makes it paid on the server. The detail page used to patch only `status`
 * locally, so the payment card kept saying "unpaid" until a reload (Amelia QA 2026-11-23). Every status
 * write must re-read the order.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 's1', orderId: 'o1' }),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('next/link', () => ({
  default: (p: { children: React.ReactNode }) => <a>{p.children}</a>,
}));
vi.mock('@ebda/ui', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock('../../../../../components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../../../components/OrderStatusBadge', () => ({ OrderStatusBadge: () => null }));
vi.mock('../../../../../components/ConfirmActionModal', () => ({ ConfirmActionModal: () => null }));
vi.mock('../../../../../components/ManualRefundModal', () => ({ ManualRefundModal: () => null }));
vi.mock('../../../../../components/order-timeline/OrderLifecycleTimeline', () => ({
  OrderLifecycleTimeline: () => null,
}));
const auth = vi.hoisted(() => ({ user: null as { role: string } | null }));
vi.mock('../../../../../lib/auth', () => ({ useAuth: () => ({ user: auth.user }) }));
vi.mock('@/hooks/useFeatures', () => ({
  useFeatures: () => ({ isEnabled: () => false, isLoading: false }),
}));
const askConfirm = vi.fn(async (_o: { consequence: string; cancelLabel?: string }) => false);
vi.mock('@/hooks/useConfirm', () => ({ useConfirm: () => askConfirm }));
vi.mock('@/components/ArrowStart', () => ({ ArrowStart: () => null }));
vi.mock('./_components/DeliveryCard', () => ({ DeliveryCard: () => null }));
vi.mock('./_components/SummaryCard', () => ({ SummaryCard: () => null }));
vi.mock('./_components/ItemsCard', () => ({ ItemsCard: () => null }));
vi.mock('./_components/PlatformCard', () => ({ PlatformCard: () => null }));
vi.mock('./_components/CustomerCard', () => ({ CustomerCard: () => null }));
vi.mock('./_components/NotesCard', () => ({ NotesCard: () => null }));
vi.mock('./_components/ShipmentCard', () => ({ ShipmentCard: () => null }));
vi.mock('./_components/OrderInstapayPanel', () => ({ OrderInstapayPanel: () => null }));
vi.mock('./_components/OrderDocumentsCard', () => ({ OrderDocumentsCard: () => null }));
vi.mock('./_components/BackorderPaybackCard', () => ({
  BackorderPaybackCard: () => <div data-testid="payback" />,
}));
vi.mock('./_components/OrderCodRiskCard', () => ({ OrderCodRiskCard: () => null }));
vi.mock('./_components/OrderEtaCard', () => ({ OrderEtaCard: () => null }));
vi.mock('./_components/PaymentCard', () => ({
  PaymentCard: ({ order }: { order: { paymentStatus: string } }) => (
    <div data-testid="pay">{order.paymentStatus}</div>
  ),
}));
vi.mock('./_components/ActionFooter', () => ({
  ActionFooter: ({ onStatusChange }: { onStatusChange: (s: string) => void }) => (
    <>
      <button onClick={() => onStatusChange('delivered')}>deliver</button>
      <button onClick={() => onStatusChange('cancelled')}>cancel-order</button>
    </>
  ),
}));

const apiGet = vi.fn();
const apiPut = vi.fn();
vi.mock('../../../../../lib/api', () => ({
  apiGet: (...a: unknown[]) => apiGet(...a),
  apiPut: (...a: unknown[]) => apiPut(...a),
  apiPost: vi.fn(),
}));

import OrderDetailPage from './page';

beforeEach(() => {
  auth.user = { role: 'store_admin' };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const order = (status: string, paymentStatus: string) => ({
  order: { id: 'o1', orderNumber: 'N1', status, paymentStatus, createdAt: '2026-11-23T00:00:00Z' },
});

describe('order detail: status write re-syncs the order', () => {
  it('shows paid after a COD order is marked delivered, without a reload', async () => {
    apiGet
      .mockResolvedValueOnce({ data: order('shipped', 'pending'), error: null })
      .mockResolvedValue({ data: order('delivered', 'paid'), error: null });
    apiPut.mockResolvedValue({ data: {}, error: null });
    render(<OrderDetailPage />);
    expect((await screen.findByTestId('pay')).textContent).toBe('pending');
    fireEvent.click(screen.getByText('deliver'));
    await waitFor(() => expect(screen.getByTestId('pay').textContent).toBe('paid'));
    expect(apiGet).toHaveBeenCalledTimes(2);
  });
});

describe('order detail: cancelling an order whose parcel is still with the courier', () => {
  const cancelWith = async (shipment: unknown) => {
    apiGet.mockImplementation(async (url: string) =>
      url.endsWith('/shipment')
        ? { data: { shipment }, error: null }
        : { data: order('shipped', 'pending'), error: null }
    );
    render(<OrderDetailPage />);
    fireEvent.click(await screen.findByText('cancel-order'));
    await waitFor(() => expect(askConfirm).toHaveBeenCalled());
    return askConfirm.mock.calls[0][0].consequence;
  };

  it('says before confirming that the parcel is still with the courier (nothing is cancelled for them)', async () => {
    const text = await cancelWith({ status: 'in_transit', carrier: 'bosta', carrierName: 'Bosta' });
    expect(text).toContain('cancelDialog.parcelStillOut');
    expect(apiPut).not.toHaveBeenCalled();
  });

  it.each(['cancelled', 'creation_failed', 'returned', 'delivered'])(
    'a %s parcel adds nothing to the question',
    async status => {
      const text = await cancelWith({ status, carrier: 'bosta', carrierName: null });
      expect(text).not.toContain('parcelStillOut');
    }
  );

  it('the way out of the dialog is named «keep the order», not a second «cancel»', async () => {
    await cancelWith(null);
    expect(askConfirm.mock.calls[0][0].cancelLabel).toBe('cancelDialog.keepLabel');
  });

  it('no shipment at all adds nothing to the question', async () => {
    const text = await cancelWith(null);
    expect(text).not.toContain('parcelStillOut');
    expect(text).not.toContain('parcelUnchecked');
  });

  it('a look that failed is said plainly, never read as "no parcel"', async () => {
    apiGet.mockImplementation(async (url: string) =>
      url.endsWith('/shipment')
        ? { data: null, error: { message: 'down' } }
        : { data: order('shipped', 'pending'), error: null }
    );
    render(<OrderDetailPage />);
    fireEvent.click(await screen.findByText('cancel-order'));
    await waitFor(() => expect(askConfirm).toHaveBeenCalled());
    expect(askConfirm.mock.calls[0][0].consequence).toContain('parcelUnchecked');
  });
});

describe('order detail: who gets the "paid back" card', () => {
  it.each([
    ['store_admin', true],
    ['staff', true],
    ['super_admin', false],
    [null, false],
  ])('%s', async (role, drawn) => {
    auth.user = role ? { role } : null;
    apiGet.mockResolvedValue({ data: order('shipped', 'paid'), error: null });
    render(<OrderDetailPage />);
    await screen.findByTestId('pay');
    expect(screen.queryByTestId('payback') !== null).toBe(drawn);
  });
});
