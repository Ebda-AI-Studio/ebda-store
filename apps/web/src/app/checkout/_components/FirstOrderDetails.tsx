'use client';

/**
 * Shown above "Finish the first order": the shopper came here because they CHANGED something, so the address and the payment
 * method that order really goes ahead with are spelled out before the tap. The details come from this page's memory, never from the
 * server's answer, and the caller shows them only to the shopper who sent them.
 */
import type { api } from '../../../lib/api';
import { useLanguage } from '../../../contexts/LanguageContext';
import { shippingSummaryLines } from '../_lib/shippingSummary';
import type { PaymentProvider } from '../types';

type OrderRequest = Parameters<typeof api.createOrder>[0];

export function FirstOrderDetails({
  order,
  provider,
  paymentProviders,
}: {
  order: OrderRequest;
  /** the payment choice as it was sent: `provider` or `provider:method` */
  provider: string;
  paymentProviders: PaymentProvider[];
}) {
  const { language, t } = useLanguage();
  const a = order.shippingAddress;
  const lines = shippingSummaryLines(
    {
      firstName: a.firstName ?? '',
      lastName: a.lastName ?? '',
      phone: a.phone ?? '',
      email: a.email ?? '',
      governorate: a.governorate ?? '',
      area: a.area ?? '',
      street: a.street ?? '',
      building: a.building ?? '',
      floor: a.floor ?? '',
      apartment: a.apartment ?? '',
      address: a.address1 ?? '',
    },
    {
      area: { en: a.area ?? '', ar: a.areaAr },
      governorate: { en: a.governorate ?? '', ar: a.governorateAr },
    },
    language === 'ar' ? 'ar' : 'en'
  );
  if (a.address2) lines.push(a.address2);
  const option = paymentProviders.find(p => p.id === provider);
  const payment = (language === 'ar' && option?.nameAr) || option?.name || provider;
  return (
    <div
      className="mt-3 rounded-[var(--radius)] border bg-card p-3 text-sm text-foreground"
      data-testid="first-order-details"
    >
      <p className="font-medium">
        {t(
          'That order goes ahead with what you sent before the change:',
          'الطلب ده هيكمّل بالبيانات اللي بعتها قبل التعديل:'
        )}
      </p>
      <dl className="mt-2 space-y-2">
        <div>
          <dt className="text-muted-foreground">{t('Address', 'العنوان')}</dt>
          {lines.map((line, i) => (
            // no `dir`: a phone or an email keeps its own reading order and sits with the page, as under "Shipping to"
            <dd key={i}>{line}</dd>
          ))}
        </div>
        <div>
          <dt className="text-muted-foreground">{t('Payment method', 'طريقة الدفع')}</dt>
          <dd>{payment}</dd>
        </div>
        {order.notes && (
          <div>
            <dt className="text-muted-foreground">{t('Notes', 'ملاحظات')}</dt>
            <dd dir="auto" className="whitespace-pre-line">
              {order.notes}
            </dd>
          </div>
        )}
      </dl>
    </div>
  );
}
