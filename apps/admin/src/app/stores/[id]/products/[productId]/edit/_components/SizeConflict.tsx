'use client';

import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import type { SizeRow } from './sizes-card-model';

/**
 * After a refused stock change (a sale since the page opened): the live number beside the typed one and the two ways on.
 * "Keep my number" makes the LIVE number the one compared against; "Use the current number" takes it. Shared by the sizes
 * card of the product page and the bulk edit, so both say and do the same.
 */
export function SizeConflict({
  row,
  onChange,
}: {
  row: SizeRow;
  onChange: (patch: Partial<SizeRow>) => void;
}) {
  const t = useT('products.edit.sizes');
  if (row.liveStock === null) return null;
  const live = row.liveStock;
  return (
    <div className="mt-2 space-y-2" role="alert">
      <p className="text-sm font-medium text-destructive-ink">
        {t('conflictNow', { count: live })}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onChange({ loadedStock: live, liveStock: null, stockTouched: false })}
        >
          {t('keepMine')}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            onChange({
              stock: String(live),
              loadedStock: live,
              liveStock: null,
              stockTouched: false,
            })
          }
        >
          {t('useCurrent')}
        </Button>
      </div>
    </div>
  );
}
