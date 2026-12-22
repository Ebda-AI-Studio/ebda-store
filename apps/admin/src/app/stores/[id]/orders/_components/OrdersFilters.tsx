'use client';

import { useEffect, useRef } from 'react';
import { useT } from '@/i18n/useT';
import { STATUS_FILTERS, type StatusFilter } from './types';

import { Button } from '@/components/ui/Button';
import { FIELD_CLASSES } from '@/components/ui/tokens';
interface OrdersFiltersProps {
  statusFilter: StatusFilter;
  onStatusFilterChange: (status: StatusFilter) => void;
  search: string;
  onSearchChange: (value: string) => void;
}

export function OrdersFilters({
  statusFilter,
  onStatusFilterChange,
  search,
  onSearchChange,
}: OrdersFiltersProps) {
  const t = useT('orders.list');
  // On a phone the strip is wider than the screen: a link that opens one tab must show which tab it opened.
  const strip = useRef<HTMLDivElement>(null);
  // `nearest`, not `center`: a tab already in view must not move, or every pick cut the strip's start (row 3791).
  useEffect(() => {
    strip.current
      ?.querySelector('[aria-pressed="true"]')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [statusFilter]);

  return (
    <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
      <div
        ref={strip}
        data-tap48=""
        // scroll padding: the chosen filter stops short of the edge, so the next one peeks in
        className="flex items-center gap-1 rounded-md bg-muted p-1 overflow-x-auto [scroll-padding-inline:2.5rem]"
      >
        {STATUS_FILTERS.map(status => (
          <Button
            type="button"
            key={status}
            aria-pressed={statusFilter === status}
            onClick={() => onStatusFilterChange(status)}
            variant={statusFilter === status ? 'soft' : 'ghost'}
            size="sm"
            // 48 px hit area (one-handed flow) with the 13 px chip text: the 44 px chip grows 2 px each way by a hit box, not by font or padding
            className="relative whitespace-nowrap before:absolute before:inset-x-0 before:-inset-y-0.5 before:content-['']"
          >
            {t(`filters.${status}`)}
          </Button>
        ))}
      </div>

      <div data-tap48="" className="relative w-full sm:w-72">
        <svg
          className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
          />
        </svg>
        <input
          type="text"
          placeholder={t('search.placeholder')}
          value={search}
          onChange={e => onSearchChange(e.target.value)}
          className={`${FIELD_CLASSES} min-h-12 ps-10`}
        />
      </div>
    </div>
  );
}
