'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { codeKey } from '../_lib/codes';
import type { Item } from '../_lib/api';

const FIRST = 10;

/** A titled list that shows the first few rows and a button for the rest. */
function Block({
  title,
  hint,
  items,
  line,
}: {
  title: string;
  hint?: string;
  items: Item[];
  line: (item: Item) => string | null;
}) {
  const t = useT('bulk.shopifyImport.details');
  const [all, setAll] = useState(false);
  if (items.length === 0) return null;
  const shown = all ? items : items.slice(0, FIRST);
  return (
    <section className="space-y-2">
      <h4 className="text-sm font-semibold text-foreground">{title}</h4>
      {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
      <ul className="divide-y rounded-md border bg-card">
        {shown.map(i => {
          const why = line(i);
          return (
            <li key={i.id} className="px-4 py-3 text-sm">
              <span className="font-medium text-foreground">{i.title ?? t('untitled')}</span>
              {why && <span className="mt-0.5 block text-muted-foreground">{why}</span>}
            </li>
          );
        })}
      </ul>
      {items.length > FIRST && !all && (
        <Button variant="outline" size="lg" onClick={() => setAll(true)}>
          {t('showAll', { count: items.length })}
        </Button>
      )}
    </section>
  );
}

/** The result in plain words: skipped products with the reason, failed photos, unfinished drafts, products to price. */
export function ImportDetails({ products }: { products: Item[] }) {
  const t = useT('bulk.shopifyImport.details');
  const has = (i: Item, flag: string) => i.flags.includes(flag);
  const created = products.filter(p => p.status === 'created');
  const reason = (i: Item) => t(codeKey(t, 'reasons', i.reasonCode));

  return (
    <div className="space-y-6">
      <Block
        title={t('incompleteTitle')}
        hint={t('incompleteHint')}
        items={created.filter(p => has(p, 'KEPT_INCOMPLETE') || has(p, 'KEPT_CHANGED'))}
        line={() => null}
      />
      <Block
        title={t('skippedTitle')}
        hint={t('skippedHint')}
        items={products.filter(p => p.status === 'skipped')}
        line={reason}
      />
      <Block
        title={t('failedTitle')}
        hint={t('failedHint')}
        items={products.filter(p => p.status === 'failed')}
        line={reason}
      />
      <Block
        title={t('photosFailedTitle')}
        hint={t('photosFailedHint')}
        items={created.filter(p => has(p, 'IMAGE_FAILED'))}
        line={() => null}
      />
      <Block
        title={t('noPhotosTitle')}
        hint={t('noPhotosHint')}
        items={created.filter(p => has(p, 'NO_IMAGES') && !has(p, 'IMAGE_FAILED'))}
        line={() => null}
      />
      <Block
        title={t('zeroPriceTitle')}
        hint={t('zeroPriceHint')}
        items={created.filter(p => has(p, 'ZERO_PRICE'))}
        line={() => null}
      />
    </div>
  );
}
