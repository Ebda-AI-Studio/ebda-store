'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { codeKey } from '../_lib/codes';
import { undoJob, type UndoResult } from '../_lib/api';

const REASONS = ['LIVE', 'EDITED', 'SOLD', 'NAMED', 'UNSURE'] as const;

/** One line that says how many stayed and why, and opens to their names. */
function KeptGroup({ label, items }: { label: string; items: UndoResult['kept'] }) {
  const t = useT('bulk.shopifyImport.undo');
  return (
    <details className="text-sm text-foreground">
      <summary className="cursor-pointer py-3.5">{label}</summary>
      <ul className="list-disc space-y-1 ps-5 text-muted-foreground">
        {items.map(k => (
          <li key={k.itemId}>{k.title || t('untitled')}</li>
        ))}
      </ul>
    </details>
  );
}

/** What the merchant sees after an undo: how much was deleted, and what stayed with the reason. */
export function UndoDone({ result }: { result: UndoResult }) {
  const t = useT('bulk.shopifyImport.undo');
  const hidden = result.kept.filter(k => k.reason === 'HIDDEN');
  const collections = hidden.filter(k => k.kind === 'collection');
  const pages = hidden.filter(k => k.kind === 'page');
  return (
    <section role="status" className="space-y-2" aria-labelledby="undo-done">
      <h3 id="undo-done" className="text-lg font-semibold text-foreground">
        {result.products > 0 ? t('doneTitle') : t('doneNone')}
      </h3>
      {result.products > 0 && (
        <p className="text-sm text-foreground">{t('doneProducts', { count: result.products })}</p>
      )}
      {REASONS.map(reason => {
        const items = result.kept.filter(k => k.reason === reason);
        if (items.length === 0) return null;
        return (
          <KeptGroup
            key={reason}
            label={t(`kept.${reason}`, { count: items.length })}
            items={items}
          />
        );
      })}
      {collections.length > 0 && (
        <KeptGroup
          label={t('hidden.collections', { count: collections.length })}
          items={collections}
        />
      )}
      {pages.length > 0 && (
        <KeptGroup label={t('hidden.pages', { count: pages.length })} items={pages} />
      )}
      {hidden.length > 0 && (
        <p className="pt-2 text-sm text-muted-foreground">
          {t('hidden.why')}
          {collections.length > 0 && ` ${t('hidden.again')}`}
        </p>
      )}
    </section>
  );
}

interface Props {
  storeId: string;
  jobId: string;
  onUndone: (result: UndoResult) => void;
}

/** Takes back what this import made and is still hidden. Nothing happens before the second press. */
export function UndoStep({ storeId, jobId, onUndone }: Props) {
  const t = useT('bulk.shopifyImport.undo');
  const te = useT('bulk.shopifyImport');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onYes() {
    setBusy(true);
    setError(null);
    const r = await undoJob(storeId, jobId);
    setBusy(false);
    setAsking(false);
    if (r.error) setError(codeKey(te, 'errors', r.error.code));
    else onUndone(r.data);
  }

  return (
    <section aria-labelledby="undo-title" className="space-y-3">
      <h3 id="undo-title" className="text-lg font-semibold text-foreground">
        {t('title')}
      </h3>
      <p className="text-sm text-muted-foreground">{t('intro')}</p>
      {asking ? (
        <div
          role="alertdialog"
          aria-labelledby="undo-q"
          className="space-y-3 rounded-md border p-4"
        >
          <p id="undo-q" className="text-sm text-foreground">
            {t('question')}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="destructive" size="lg" onClick={() => void onYes()} disabled={busy}>
              {busy ? t('busy') : t('yes')}
            </Button>
            <Button variant="outline" size="lg" onClick={() => setAsking(false)} disabled={busy}>
              {t('no')}
            </Button>
          </div>
        </div>
      ) : (
        <Button variant="outline" size="lg" onClick={() => setAsking(true)}>
          {t('button')}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive-ink">
          {te(error)}
        </p>
      )}
    </section>
  );
}
