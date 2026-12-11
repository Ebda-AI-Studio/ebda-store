'use client';
import { useLanguage } from '@/contexts/LanguageContext';
import { useStore } from '@/contexts/StoreContext';
import { useDeliverySummary } from '@/hooks/useDeliverySummary';
import { useLocalePrice } from '@/hooks/useLocalePrice';
import { productDeliveryText } from '@/lib/delivery-price';

/**
 * The delivery price under the buy button (audit row 9). The line keeps its height while the answer is on its way and always ends
 * with a sentence, so nothing below it jumps.
 */
export function DeliveryPriceLine() {
  const { store } = useStore();
  const { language, t } = useLanguage();
  const formatPrice = useLocalePrice();
  const { summary, failed } = useDeliverySummary(store.id);
  const text = summary
    ? productDeliveryText(summary, language === 'ar' ? 'ar' : 'en', formatPrice)
    : failed
      ? t('The delivery price is shown at checkout', 'سعر التوصيل بيظهر عند الدفع')
      : null;

  return (
    <div data-testid="delivery-price" className="mt-3 flex items-start gap-2 text-foreground">
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
      >
        <path d="M12 21s-7-5.6-7-11a7 7 0 1114 0c0 5.4-7 11-7 11zM12 12.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5z" />
      </svg>
      <p className="min-h-5 min-w-0 text-sm" aria-live="polite">
        {text}
      </p>
    </div>
  );
}
