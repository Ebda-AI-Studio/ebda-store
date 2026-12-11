'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { codeKey } from '../_lib/codes';
import { publishJob, type Item, type Job, type PublishResult } from '../_lib/api';
import { CheckRow } from './CheckRow';

/** One call publishes up to 400 drafts; an import holds at most 500, so this is a safety stop, never the normal path. */
const MAX_CALLS = 6;

interface Props {
  storeId: string;
  job: Job;
  /** Drafts that "publish all" will make visible (no unfinished-draft flag, price above zero). */
  drafts: Item[];
  onPublished: (outcome: Outcome) => void;
}

export interface Outcome {
  published: number;
  incomplete: number;
  incompleteCollections: number;
  incompletePages: number;
  refused: number;
  remaining: number;
}

/** What the merchant sees after a publish: how many are visible now, and what is still waiting. */
export function PublishDone({ storeId, outcome }: { storeId: string; outcome: Outcome }) {
  const t = useT('bulk.shopifyImport.publish');
  return (
    <section role="status" className="space-y-2" aria-labelledby="pub-done">
      <h3 id="pub-done" className="text-lg font-semibold text-foreground">
        {t('doneTitle', { count: outcome.published })}
      </h3>
      {outcome.published === 0 && <p className="text-sm text-foreground">{t('doneNone')}</p>}
      {outcome.remaining > 0 && (
        <p className="text-sm text-foreground">
          {t('doneRemaining', { count: outcome.remaining })}
        </p>
      )}
      {outcome.refused > 0 && (
        <p className="text-sm text-foreground">{t('doneRefused', { count: outcome.refused })}</p>
      )}
      {outcome.incomplete > 0 && (
        <p className="text-sm text-foreground">
          {t('doneIncomplete', { count: outcome.incomplete })}
        </p>
      )}
      {outcome.incompleteCollections > 0 && (
        <p className="text-sm text-foreground">
          {t('doneIncompleteCollections', { count: outcome.incompleteCollections })}
        </p>
      )}
      {outcome.incompletePages > 0 && (
        <p className="text-sm text-foreground">
          {t('doneIncompletePages', { count: outcome.incompletePages })}
        </p>
      )}
      <Link
        href={`/stores/${storeId}/products`}
        className="inline-flex min-h-[48px] items-center text-sm font-medium text-primary-ink underline-offset-4 hover:underline"
      >
        {t('seeProducts')}
      </Link>
    </section>
  );
}

/**
 * The separate, explicit publish step. Everything the import made is a draft; this is the only place that makes anything visible.
 * The two server confirmations (prices not in EGP, products without stock) are steps of this flow, not errors.
 */
export function PublishStep({ storeId, job, drafts, onPublished }: Props) {
  const t = useT('bulk.shopifyImport.publish');
  const te = useT('bulk.shopifyImport');
  const needsCurrency = job.sourceCurrency !== 'EGP' && !job.currencyAcknowledged;
  const [mode, setMode] = useState<'all' | 'chosen'>('all');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [currencyOk, setCurrencyOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stockCount, setStockCount] = useState<number | null>(null);

  const count = mode === 'all' ? drafts.length : chosen.size;
  const ids = useMemo(() => [...chosen], [chosen]);

  async function run(ackStock: boolean) {
    setBusy(true);
    setError(null);
    setStockCount(null);
    let published = 0;
    let last: PublishResult | null = null;
    for (let call = 0; call < MAX_CALLS; call++) {
      const r = await publishJob(storeId, job.id, {
        ...(needsCurrency ? { acknowledgeCurrency: true } : {}),
        ...(ackStock ? { acknowledgeStock: true } : {}),
        ...(mode === 'chosen' ? { itemIds: ids } : {}),
      });
      if (r.error) {
        setBusy(false);
        if (r.error.code === 'STOCK_NOT_ENTERED') {
          const n = Number(r.error.details?.count);
          setStockCount(Number.isFinite(n) ? n : count);
          return;
        }
        return setError(codeKey(te, 'errors', r.error.code));
      }
      last = r.data;
      published += r.data.published;
      // Zero-price drafts are refused and offered again on every call: stop when a call publishes nothing.
      if (r.data.remaining === 0 || r.data.published === 0) break;
    }
    setBusy(false);
    onPublished({
      published,
      incomplete: last?.incomplete ?? 0,
      incompleteCollections: last?.incompleteCollections ?? 0,
      incompletePages: last?.incompletePages ?? 0,
      // the last call's refused list is what is still held back (a refused product is offered again on every call)
      refused: last?.refused.length ?? 0,
      remaining: last?.remaining ?? 0,
    });
  }

  if (drafts.length === 0) {
    return (
      <section aria-labelledby="pub-title" className="space-y-2">
        <h3 id="pub-title" className="text-lg font-semibold text-foreground">
          {t('title')}
        </h3>
        <p className="text-sm text-muted-foreground">{t('nothingToPublish')}</p>
      </section>
    );
  }

  return (
    <section aria-labelledby="pub-title" className="space-y-4">
      <div>
        <h3 id="pub-title" className="text-lg font-semibold text-foreground">
          {t('title')}
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">{t('intro')}</p>
      </div>

      {needsCurrency && (
        <div role="group" aria-labelledby="cur-title" className="space-y-1">
          <p id="cur-title" className="text-sm font-medium text-warning-ink">
            {job.sourceCurrency
              ? t('currencyOther', { currency: job.sourceCurrency })
              : t('currencyUnknown')}
          </p>
          <p className="text-sm text-foreground">{t('currencyScope')}</p>
          <p className="text-sm text-muted-foreground">{t('currencyHeldOnly')}</p>
          <CheckRow id="cur-ok" checked={currencyOk} onChange={setCurrencyOk}>
            {t('currencyCheck')}
          </CheckRow>
        </div>
      )}

      <fieldset className="space-y-1">
        <legend className="sr-only">{t('modeLegend')}</legend>
        <label className="flex min-h-[48px] cursor-pointer items-center gap-3 py-3 text-sm text-foreground">
          <input
            type="radio"
            name="publish-mode"
            checked={mode === 'all'}
            onChange={() => setMode('all')}
            className="h-6 w-6 shrink-0 border-border text-primary focus:ring-primary"
          />
          {t('modeAll', { count: drafts.length })}
        </label>
        <label className="flex min-h-[48px] cursor-pointer items-center gap-3 py-3 text-sm text-foreground">
          <input
            type="radio"
            name="publish-mode"
            checked={mode === 'chosen'}
            onChange={() => setMode('chosen')}
            className="h-6 w-6 shrink-0 border-border text-primary focus:ring-primary"
          />
          {t('modeChosen')}
        </label>
      </fieldset>

      {mode === 'chosen' && (
        <div className="rounded-md border bg-card">
          <div className="flex flex-wrap gap-2 border-b p-2">
            <Button
              variant="ghost"
              size="lg"
              onClick={() => setChosen(new Set(drafts.map(d => d.id)))}
            >
              {t('selectAll')}
            </Button>
            <Button variant="ghost" size="lg" onClick={() => setChosen(new Set())}>
              {t('selectNone')}
            </Button>
          </div>
          <ul className="max-h-96 divide-y overflow-y-auto px-3" aria-label={t('listAria')}>
            {drafts.map(d => (
              <li key={d.id}>
                <CheckRow
                  id={`pick-${d.id}`}
                  checked={chosen.has(d.id)}
                  onChange={on =>
                    setChosen(prev => {
                      const next = new Set(prev);
                      if (on) next.add(d.id);
                      else next.delete(d.id);
                      return next;
                    })
                  }
                >
                  {d.title ?? t('untitled')}
                </CheckRow>
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="text-sm text-foreground">
        {mode === 'all' ? t('willShowAll', { count }) : t('willShowChosen', { count })}
        {mode === 'chosen' && count > 0 && ` ${t('chosenNoExtras')}`}
      </p>

      {stockCount !== null && (
        <div
          role="alertdialog"
          aria-labelledby="stock-title"
          className="space-y-3 rounded-md border border-warning/50 p-4"
        >
          <p id="stock-title" className="text-sm text-foreground">
            {t('stockWarning', { count: stockCount })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="lg" onClick={() => void run(true)} disabled={busy}>
              {t('stockContinue')}
            </Button>
            <Button variant="outline" size="lg" onClick={() => setStockCount(null)}>
              {t('stockBack')}
            </Button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="text-sm text-destructive-ink">
          {te(error)}
        </p>
      )}

      {stockCount === null && (
        <Button
          size="lg"
          onClick={() => void run(false)}
          disabled={busy || count === 0 || (needsCurrency && !currencyOk)}
        >
          {busy ? t('publishing') : t('button', { count })}
        </Button>
      )}
    </section>
  );
}
