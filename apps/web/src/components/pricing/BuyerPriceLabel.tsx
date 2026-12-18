'use client';

import { useLanguage } from '../../contexts/LanguageContext';
import { BUYER_PRICE_LABEL } from '../../lib/b2b-tiers';

/** The small label under a price that is the signed-in buyer's own (the product page's wording, one source). */
export function BuyerPriceLabel({ className }: { className?: string }) {
  const { t } = useLanguage();
  return (
    <span
      className={className ?? 'block text-xs font-medium text-primary'}
      data-testid="buyer-price-label"
    >
      {t(BUYER_PRICE_LABEL.en, BUYER_PRICE_LABEL.ar)}
    </span>
  );
}
