// @vitest-environment jsdom
/** A partly refunded order says what went back, from the server's figure. */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('../../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'ar', t: (_en: string, ar: string) => ar }),
}));
vi.mock('../../../../hooks/useLocalePrice', () => ({
  useLocalePrice: () => (n: number) => `${n / 100} ج.م`,
}));

import { OrderRefundLine, shopperPaymentLabel } from './OrderRefund';

afterEach(cleanup);
const order = { status: 'delivered', paymentStatus: 'paid', total: 18000, payments: [] };

it('shows the refunded amount and "partly refunded" instead of plain "paid"', () => {
  const partly = { ...order, refundedTotal: 12000 };
  render(<OrderRefundLine order={partly} />);
  expect(screen.getByTestId('order-refunded').textContent).toBe('رجعلك120 ج.م');
  expect(shopperPaymentLabel(partly, 'ar')).toBe('استرداد جزئي');
  expect(shopperPaymentLabel(partly, 'en')).toBe('Partially refunded');
});

it('says nothing about a refund when nothing went back', () => {
  const { container } = render(<OrderRefundLine order={{ ...order, refundedTotal: 0 }} />);
  expect(container.innerHTML).toBe('');
  expect(shopperPaymentLabel({ ...order, refundedTotal: 0 }, 'en')).toBe('Paid');
});
