'use client';

import { useCallback } from 'react';
import { formatPrice as formatPriceBase } from '@/lib/format';
import { useLanguage } from '../contexts/LanguageContext';
import { useStoreNumerals } from './useNumerals';

/**
 * Locale-aware price formatter — the ONE price formatter of the storefront.
 *
 * Arabic shoppers read `450 ج.م` and English shoppers `EGP 450`, with Western digits
 * in both (Ruling DIGITS-1). A whole amount drops its zero fraction.
 */
export function useLocalePrice(): (
  amount: number,
  /** `fixedDecimals`: "50.00", for a whole amount that stands beside "120.50". */
  opts?: { fixedDecimals?: boolean }
) => string {
  const { language } = useLanguage();
  const numerals = useStoreNumerals();
  const locale = language === 'ar' ? 'ar' : 'en';
  return useCallback(
    // A price never splits from its currency at a line end ("32,000" over "ج.م" at 390): the one
    // space is a no-break space on every storefront price path (STOP-2 re-audit).
    (amount: number, opts?: { fixedDecimals?: boolean }) =>
      formatPriceBase(amount, {
        locale,
        numerals,
        fixedDecimals: opts?.fixedDecimals === true,
      }).replace(' ', '\u00A0'),
    [locale, numerals]
  );
}
