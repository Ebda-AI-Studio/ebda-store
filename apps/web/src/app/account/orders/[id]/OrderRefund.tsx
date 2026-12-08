'use client';

import { orderPaymentSummary } from '@ebda/shared';
import { useLanguage } from '../../../../contexts/LanguageContext';
import { useLocalePrice } from '../../../../hooks/useLocalePrice';
import { orderPaymentStatusLabel, paymentStatusLabel } from '@/lib/order-labels';

type RefundInput = Parameters<typeof orderPaymentSummary>[0];

/**
 * The word of the payment badge. A refund of a part (through a return, or recorded by the shop) leaves `paymentStatus` on "paid";
 * the money the server recorded decides, by the same rule as the merchant's payment card.
 */
export function shopperPaymentLabel(order: RefundInput, language: 'en' | 'ar'): string {
  const { state } = orderPaymentSummary(order);
  return state === 'partially_refunded' || state === 'refunded'
    ? paymentStatusLabel(state, language)
    : orderPaymentStatusLabel(order.paymentStatus, language);
}

/** What went back to the shopper, under the order total. Amounts come from the server (`refundedTotal`). */
export function OrderRefundLine({ order }: { order: RefundInput }) {
  const { t } = useLanguage();
  const formatPrice = useLocalePrice();
  const { refunded } = orderPaymentSummary(order);
  if (refunded <= 0) return null;
  return (
    <div className="flex justify-between" data-testid="order-refunded">
      <span className="text-foreground">{t('Refunded to you', 'رجعلك')}</span>
      <span className="font-medium text-foreground">{formatPrice(refunded)}</span>
    </div>
  );
}
