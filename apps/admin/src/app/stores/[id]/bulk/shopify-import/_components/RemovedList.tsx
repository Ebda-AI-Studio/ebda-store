'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { codeKey } from '../_lib/codes';
import { listRemoved, restoreRemoved, type CallError, type Removed } from '../_lib/api';

interface Props {
  storeId: string;
  jobId: string;
  onRestored: () => void;
}

/** The drafts an undo removed, each with a Restore button. The server offers them for 30 days. */
export function RemovedList({ storeId, jobId, onRestored }: Props) {
  const t = useT('bulk.shopifyImport.undo');
  const te = useT('bulk.shopifyImport');
  const locale = useLocale();
  const [list, setList] = useState<Removed | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The server's own sentence says what to change (a SKU or a barcode now used elsewhere).
  const say = useCallback(
    (e: CallError) => {
      const own = e.details?.[locale === 'ar' ? 'messageAr' : 'messageEn'];
      return typeof own === 'string' ? own : te(codeKey(te, 'errors', e.code));
    },
    [locale, te]
  );

  const load = useCallback(async () => {
    const r = await listRemoved(storeId, jobId);
    if (!r.error) setList(r.data);
    // NOT_FOUND: there is nothing to offer here
    else if (r.error.code !== 'NOT_FOUND') setError(say(r.error));
  }, [storeId, jobId, say]);

  useEffect(() => {
    void load();
  }, [load]);

  async function onRestore(itemId: string) {
    setBusy(itemId);
    setError(null);
    const r = await restoreRemoved(storeId, jobId, itemId);
    if (r.error) setError(say(r.error));
    else onRestored();
    await load();
    setBusy(null);
  }

  if (!error && (!list || list.total === 0)) return null;
  return (
    <section aria-labelledby="removed-title" className="space-y-2">
      <h3 id="removed-title" className="text-lg font-semibold text-foreground">
        {t('removed.title')}
      </h3>
      <p className="text-sm text-muted-foreground">{t('removed.note')}</p>
      {error && (
        <p role="alert" className="text-sm text-destructive-ink">
          {error}
        </p>
      )}
      <ul className="divide-y rounded-md border">
        {list?.items.map(i => (
          <li key={i.itemId} className="flex items-center justify-between gap-3 px-3 py-2">
            <span className="min-w-0 break-words text-sm text-foreground">
              {i.title || t('untitled')}
            </span>
            <Button
              variant="outline"
              size="lg"
              disabled={busy !== null}
              onClick={() => void onRestore(i.itemId)}
              aria-label={t('removed.restoreNamed', { name: i.title || t('untitled') })}
            >
              {busy === i.itemId ? t('removed.busy') : t('removed.restore')}
            </Button>
          </li>
        ))}
      </ul>
      {list && list.total > list.items.length && (
        <p className="text-sm text-muted-foreground">
          {t('removed.more', { count: list.total - list.items.length })}
        </p>
      )}
    </section>
  );
}
