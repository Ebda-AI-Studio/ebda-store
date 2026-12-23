'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@ebda/ui';
import { api, type Order } from '@/lib/api';
import { pickLocalizedName } from '@/templates/shared/display-helpers';
import { useLocalePrice } from '../../../hooks/useLocalePrice';
import { useNumerals } from '../../../hooks/useNumerals';
import { useLanguage } from '../../../contexts/LanguageContext';

/** Where the order being paid goes. A guest without the order's link token is only given the city, state and country. */
export function OrderAddressLine({ order }: { order: Order }) {
  const { t } = useLanguage();
  const a = (order.shippingAddress ?? {}) as unknown as Record<string, string | null | undefined>;
  const text = [
    [a.firstName, a.lastName].filter(Boolean).join(' '),
    a.address1,
    a.address2,
    a.city,
    a.state,
  ]
    .filter(Boolean)
    .join(t(', ', '، '));
  if (!text) return null;
  return (
    <p data-testid="order-to-pay-address" className="text-sm text-muted-foreground">
      {t('Delivery to', 'التوصيل إلى')}: <bdi>{text}</bdi>
    </p>
  );
}

/**
 * The order's OWN goods, address and amount, then the pay button given as children: nothing is paid unseen, so while the
 * order cannot be read there is a "try again" for the read and no button.
 */
export function OrderToPay({ orderId, children }: { orderId: string; children: ReactNode }) {
  const { t, isRtl } = useLanguage();
  const formatPrice = useLocalePrice();
  const { localize } = useNumerals();
  const [order, setOrder] = useState<Order | null>(null);
  const [failed, setFailed] = useState(false);
  const [reads, setReads] = useState(0);

  useEffect(() => {
    let gone = false;
    setFailed(false);
    api
      .getOrder(orderId)
      .then(found => {
        if (gone) return;
        if (found.success && found.data?.order) setOrder(found.data.order);
        else setFailed(true);
      })
      .catch(() => {
        if (!gone) setFailed(true);
      });
    return () => {
      gone = true;
    };
  }, [orderId, reads]);

  if (!order) {
    if (!failed) return null;
    return (
      <div className="space-y-2">
        <p role="alert" className="text-sm text-muted-foreground">
          {t("We couldn't load your order.", 'معرفناش نحمّل طلبك.')}
        </p>
        <Button size="lg" variant="outline" onClick={() => setReads(n => n + 1)}>
          {t('Try again', 'جرّب تاني')}
        </Button>
      </div>
    );
  }
  return (
    <div data-testid="order-to-pay" className="space-y-2 text-start">
      <p className="text-sm font-semibold text-foreground">
        {t('Order', 'طلب')} <bdi>#{order.orderNumber}</bdi>
      </p>
      <ul className="space-y-1 text-sm text-foreground">
        {(order.items ?? []).map(item => (
          <li key={item.id}>
            {/* the receipt's markup, so both put the number and the × the same way */}
            <span className="opacity-80">
              <span dir="ltr">{localize(item.quantity)}</span>×
            </span>{' '}
            {pickLocalizedName(item.product, isRtl) ?? t('Product', 'منتج')}
          </li>
        ))}
      </ul>
      <OrderAddressLine order={order} />
      <p className="flex justify-between gap-3 text-sm font-bold text-foreground">
        <span>{t('Amount to pay', 'المبلغ المطلوب')}</span>
        <bdi data-testid="order-to-pay-amount">
          {formatPrice(Math.max(0, order.total - (order.walletAmount ?? 0)))}
        </bdi>
      </p>
      <div className="pt-2">{children}</div>
    </div>
  );
}
