// @vitest-environment jsdom
/**
 * 2026-12-21 (controller, live on Amelia as platform super-admin): More offered «Partial refund», which then failed FORBIDDEN. Refunds are
 * the store's own team only (like shipping): a super-admin is shown none of the refund actions, only the «Only this store's own team» note.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ToastProvider } from '@ebda/ui';
import type { OrderDetail, OrderPaymentDetail } from './types';

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true, rich: (key: string) => key });
  return { useTranslations: () => t, useLocale: () => 'en' };
});
const api = vi.hoisted(() => ({ apiRequest: vi.fn(), apiGet: vi.fn(), apiPost: vi.fn() }));
vi.mock('../../../../../../lib/api', () => api);
vi.mock('../../../../../../components/instapay/api', () => ({ postMultipart: vi.fn() }));

import { ActionFooter } from './ActionFooter';

const payment = (o: Partial<OrderPaymentDetail>): OrderPaymentDetail => ({
  id: 'pay-1',
  provider: 'paymob',
  status: 'completed',
  amount: 12000,
  createdAt: '2026-09-01T00:00:00.000Z',
  ...o,
});
const order = (o: Partial<OrderDetail>): OrderDetail =>
  ({
    id: 'order-1',
    storeId: 'store-1',
    orderNumber: 'ORD-1001',
    subtotal: 12000,
    tax: 0,
    shipping: 0,
    discount: 0,
    total: 12000,
    currency: 'EGP',
    notes: null,
    customerNotes: null,
    shippingAddress: null,
    billingAddress: null,
    shippedAt: null,
    deliveredAt: null,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    items: [],
    payments: [],
    status: 'confirmed',
    paymentStatus: 'paid',
    ...o,
  }) as OrderDetail;

function footer(o: OrderDetail, role: 'super_admin' | 'store_admin') {
  return (
    <ToastProvider>
      <ActionFooter
        order={o}
        storeId="store-1"
        isUpdating={false}
        canRefund
        userRole={role}
        onStatusChange={() => {}}
        onMarkPaid={() => {}}
        onPrintInvoice={() => {}}
        onPaymentRefreshed={() => {}}
      />
    </ToastProvider>
  );
}
afterEach(cleanup);

const delivered = order({
  status: 'delivered',
  payments: [payment({ provider: 'cod', status: 'pending' })],
});
const provider = order({
  status: 'confirmed',
  payments: [payment({ provider: 'paymob', transactionId: 'tx-1' })],
});
const cancelledPaid = order({ status: 'cancelled', payments: [payment({ provider: 'cod' })] });

describe('refund actions belong to the store team, not to a platform super-admin', () => {
  it('the store owner is offered partial refund and the provider refund', () => {
    render(footer(delivered, 'store_admin'));
    fireEvent.click(screen.getByLabelText('more'));
    expect(screen.getByText('button')).toBeTruthy(); // Partial refund
    cleanup();
    render(footer(provider, 'store_admin'));
    fireEvent.click(screen.getByLabelText('more'));
    expect(screen.getByTitle('buttonTooltip')).toBeTruthy(); // Refund via provider
  });

  it('a super-admin sees neither, and is told why', () => {
    render(footer(delivered, 'super_admin'));
    fireEvent.click(screen.getByLabelText('more'));
    expect(screen.queryByText('button')).toBeNull();
    expect(screen.getByText('refundTeamOnly')).toBeTruthy();
    cleanup();
    render(footer(provider, 'super_admin'));
    fireEvent.click(screen.getByLabelText('more'));
    expect(screen.queryByTitle('buttonTooltip')).toBeNull();
    expect(screen.getByText('refundTeamOnly')).toBeTruthy();
  });

  it('a super-admin is not offered "Mark as refunded" on a paid, cancelled order; the owner is', () => {
    const asOwner = render(footer(cancelledPaid, 'store_admin'));
    const ownerHas = !!asOwner.container.textContent?.includes('refunded');
    cleanup();
    const asAdmin = render(footer(cancelledPaid, 'super_admin'));
    expect(asAdmin.container.textContent).not.toContain('refunded');
    expect(ownerHas).toBe(true);
  });
});

describe('mark paid belongs to the store team (row 3882)', () => {
  const unpaid = order({ status: 'confirmed', paymentStatus: 'unpaid' });

  it('the owner is offered it, a platform super-admin is not', () => {
    render(footer(unpaid, 'store_admin'));
    expect(screen.getByText('markPaid')).toBeTruthy();
    cleanup();
    render(footer(unpaid, 'super_admin'));
    expect(screen.queryByText('markPaid')).toBeNull();
  });
});
