'use client';
import { useLanguage } from '@/contexts/LanguageContext';
import { useStore } from '@/contexts/StoreContext';
import { useNumerals } from '@/hooks/useNumerals';
import { useLocalePrice } from '@/hooks/useLocalePrice';
import { instalmentText, resolveInstalment } from '@/lib/instalment';
import type { InstalmentOffer } from '@/lib/instalment-offer';

/**
 * The PDP instalment estimate (Ruling B2-9). Renders NOTHING unless the merchant enabled it, the checkout offers instalments, the
 * displayed price (the selected variant's sale price, never the struck compare-at) is at least
 * their minimum, and the product can be bought now. Inline in the price row, muted, 12px+: the
 * fold does not move. PDP ONLY: the static scan in tests/unit/instalment-line-render.test.tsx
 * pins that this component has exactly one importer (never a card path, the cart or checkout).
 */
export function InstalmentLine({
  priceMinor,
  buyable,
  offer,
  gold = false,
}: {
  priceMinor: number;
  buyable: boolean;
  /** What the checkout really offers (`fetchInstalmentOffer`); null = no instalments, no line. */
  offer: InstalmentOffer | null;
  /** The chosen piece is priced by gold weight. */
  gold?: boolean;
}) {
  const { store } = useStore();
  const { language } = useLanguage();
  const { localize } = useNumerals();
  const money = useLocalePrice();
  const r = resolveInstalment(
    (store?.settings as Record<string, unknown> | undefined)?.instalments,
    priceMinor,
    buyable
  );
  if (!r || !offer || (gold && !offer.gold)) return null;
  return (
    <span
      data-testid="instalment-line"
      className="inline-block w-full max-w-full text-balance text-xs text-muted-foreground sm:w-auto"
    >
      {instalmentText(language === 'ar' ? 'ar' : 'en', r, money, localize)}
    </span>
  );
}
