'use client';

import { useShippingZones } from '../../hooks/useShippingZones';
import { useDeliverySummary } from '../../hooks/useDeliverySummary';
import { useLocalePrice } from '../../hooks/useLocalePrice';
import Link from '../../components/StoreLink';
import { ShopChrome } from '../../components';
import { useStore, useStoreUrl } from '../../contexts/StoreContext';
import { useLanguage } from '../../contexts/LanguageContext';
import {
  checkoutDeliveryEta,
  deliveryDaysRule,
  formatEstimatedDays,
} from '../../lib/delivery-estimate';
import { feeText, freeOverText, productDeliveryText } from '../../lib/delivery-price';
import { freeOverAmount } from '@ebda/shared';

interface ShippingZone {
  id: string;
  name: string;
  nameAr?: string;
  areas: string[];
  areasAr?: string[];
  deliveryFee: number;
  freeShippingThreshold?: number | null;
  estimatedDays?: number | null;
  estimatedDaysMin?: number | null;
  estimatedDaysMax?: number | null;
}

/**
 * The shop's real delivery prices and times. Two models: area prices (what the shipping settings write), listed per governorate from
 * the server's summary, and zones, which carry their own times. A shop with one price gets one sentence, not 27 equal rows.
 */
export default function ShippingClient() {
  const { store } = useStore();
  const { zones, isLoading, fetchError } = useShippingZones<ShippingZone>(store.id);
  const { summary, failed } = useDeliverySummary(store.id, { detail: true });
  const storeUrl = useStoreUrl();
  const { language, t } = useLanguage();
  const formatPrice = useLocalePrice();
  const lang = language === 'ar' ? 'ar' : 'en';

  const loading = isLoading || (!summary && !failed);
  const broken = !loading && (failed || fetchError);
  const governorates = summary?.governorates ?? [];
  const samePrice = summary?.state === 'one' || summary?.state === 'free';
  const listGovernorates = governorates.length > 0 && !(samePrice && summary?.everywhere);
  const listZones = governorates.length === 0 && zones.length > 0;
  const days = loading
    ? null
    : checkoutDeliveryEta(
        {
          zones,
          address: {},
          storeDeliveryDays: (store.settings as { deliveryDays?: unknown } | undefined)
            ?.deliveryDays,
        },
        lang
      );

  return (
    <ShopChrome>
      <div className="mx-auto min-h-[80svh] w-full max-w-3xl flex-1 px-4 py-12 sm:px-6 lg:px-8">
        <h1 className="text-3xl font-bold text-foreground">
          {t('Delivery prices and times', 'أسعار ومواعيد التوصيل')}
        </h1>

        <section className="mt-8 min-h-24" aria-busy={loading}>
          {loading && (
            <p className="text-muted-foreground">
              {t('Loading delivery prices...', 'بنحمّل أسعار التوصيل...')}
            </p>
          )}
          {broken && (
            <p className="text-foreground">
              {t(
                'The delivery prices did not load. You see the price at checkout before you order.',
                'أسعار التوصيل متحمّلتش. هتشوف السعر عند الدفع قبل ما تأكد الطلب.'
              )}
            </p>
          )}
          {!loading && !broken && summary && (
            <>
              {!listZones && (
                <p className="text-lg font-medium text-foreground">
                  {productDeliveryText(summary, lang, formatPrice)}
                </p>
              )}
              {days && <p className="mt-1 text-muted-foreground">{days}</p>}

              {listGovernorates && (
                <ul data-testid="delivery-governorates" className="mt-6 border-t border-border">
                  {governorates.map(g => {
                    // one free-delivery amount for every place is already in the sentence above
                    const free = summary.freeOver ? null : freeOverText(g, lang, formatPrice);
                    return (
                      <li
                        key={g.en}
                        className="flex items-baseline justify-between gap-4 border-b border-border py-3"
                      >
                        <span className="min-w-0 text-foreground">
                          {g[lang]}
                          {!g.allAreas && (
                            <span className="block text-sm text-muted-foreground">
                              {t('Some areas only', 'بعض المناطق بس')}
                            </span>
                          )}
                        </span>
                        <span className="text-end tabular-nums text-foreground">
                          {feeText(g, lang, formatPrice)}
                          {free && (
                            <span className="block text-sm text-muted-foreground">{free}</span>
                          )}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}

              {listZones && (
                <ul data-testid="delivery-zones" className="border-t border-border">
                  {zones.map(zone => {
                    const over = freeOverAmount(zone.freeShippingThreshold); // a stored 0 or less is no amount
                    const fee = zone.deliveryFee;
                    const areas = lang === 'ar' && zone.areasAr?.length ? zone.areasAr : zone.areas;
                    return (
                      <li
                        key={zone.id}
                        className="flex items-baseline justify-between gap-4 border-b border-border py-4"
                      >
                        <div className="min-w-0">
                          <h2 className="font-medium text-foreground">
                            {lang === 'ar' && zone.nameAr ? zone.nameAr : zone.name}
                          </h2>
                          {areas.length > 0 && (
                            <p className="text-sm text-muted-foreground">
                              {areas.join(lang === 'ar' ? '، ' : ', ')}
                            </p>
                          )}
                          {(zone.estimatedDays || zone.estimatedDaysMin) && (
                            <p className="text-sm text-muted-foreground">
                              {formatEstimatedDays(zone, lang)}
                            </p>
                          )}
                        </div>
                        <p className="shrink-0 text-end tabular-nums text-foreground">
                          {fee === 0 ? t('Free', 'مجاني') : formatPrice(fee)}
                          {over !== null && fee > 0 && (
                            <span className="block text-sm text-muted-foreground">
                              {t(`Free from ${formatPrice(over)}`, `مجاني من ${formatPrice(over)}`)}
                            </span>
                          )}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}

              {(days || (listZones && zones.some(z => z.estimatedDays || z.estimatedDaysMin))) && (
                <p data-testid="delivery-days-rule" className="mt-4 text-muted-foreground">
                  {deliveryDaysRule(
                    (store.settings as { deliveryOffDays?: unknown } | undefined)?.deliveryOffDays,
                    lang
                  )}
                </p>
              )}

              {(listZones || (listGovernorates && !summary.everywhere)) && (
                <p className="mt-4 text-muted-foreground">
                  {t(
                    'If your governorate is not listed, contact the store before ordering.',
                    'لو محافظتك مش في القائمة، كلّم المتجر قبل ما تطلب.'
                  )}
                </p>
              )}
            </>
          )}
        </section>

        {/* In place but not shown until the prices above have their height: nothing the shopper reads moves. */}
        <section className={`mt-10 ${loading ? 'invisible' : ''}`}>
          <h2 className="text-xl font-semibold text-foreground">
            {t('Follow your order', 'تابع طلبك')}
          </h2>
          <p className="mt-2 text-muted-foreground">
            {t(
              'Follow your order from the link you see after ordering. If you gave an email address, we send updates there too.',
              'تابع طلبك من لينك الطلب اللي بيظهرلك بعد ما تطلب. ولو كتبت إيميلك، هنبعتلك عليه التحديثات.'
            )}
          </p>
        </section>

        <p className={`mt-8 text-muted-foreground ${loading ? 'invisible' : ''}`}>
          {t('Have a question about delivery?', 'عندك سؤال عن التوصيل؟')}{' '}
          <Link
            href={storeUrl('/contact')}
            className="inline-flex min-h-11 items-center text-primary underline underline-offset-4"
          >
            {t('Contact the store', 'كلّم المتجر')}
          </Link>
        </p>
      </div>
    </ShopChrome>
  );
}
