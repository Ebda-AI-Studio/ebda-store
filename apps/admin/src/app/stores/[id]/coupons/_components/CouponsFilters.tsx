'use client';

import { useT } from '@/i18n/useT';
import type { CouponStatusFilter } from './types';
import { FIELD_CLASSES } from '@/components/ui/tokens';

interface CouponsFiltersProps {
  searchTerm: string;
  onSearchTermChange: (value: string) => void;
  filterActive: CouponStatusFilter;
  onFilterActiveChange: (value: CouponStatusFilter) => void;
  onSubmitSearch: () => void;
}

/**
 * Search input + status select for the coupons list.
 */
export function CouponsFilters({
  searchTerm,
  onSearchTermChange,
  filterActive,
  onFilterActiveChange,
  onSubmitSearch,
}: CouponsFiltersProps) {
  const t = useT('coupons.filters');

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
      <div className="min-w-0 sm:flex-1">
        <input
          type="text"
          placeholder={t('searchPlaceholder')}
          aria-label={t('searchPlaceholder')}
          value={searchTerm}
          onChange={e => onSearchTermChange(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && onSubmitSearch()}
          className={`${FIELD_CLASSES} sm:max-w-md`}
        />
      </div>
      <select
        value={filterActive}
        onChange={e => onFilterActiveChange(e.target.value as CouponStatusFilter)}
        aria-label={t('statusAriaLabel')}
        // FIELD_CLASSES is full width: beside the search box it has to be given its own width, or it takes the whole row.
        className={`${FIELD_CLASSES} sm:max-w-48`}
      >
        <option value="all">{t('statusAll')}</option>
        <option value="active">{t('statusActive')}</option>
        <option value="inactive">{t('statusInactive')}</option>
      </select>
    </div>
  );
}
