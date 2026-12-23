'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { useLanguage } from '@/contexts/LanguageContext';
import { useToast } from '@/contexts/ToastContext';
import { apiGet, apiPost } from '@/lib/api';
import { fmt, formatDateTime, formatMoney } from '@/lib/format';

interface MissingReceiptsData {
  retryWindowDays: number;
  /** Absent when the API could not read the state: the block then says it could not check, never a 0. */
  total?: number;
  retryable?: number;
  orders?: Array<{
    id: string;
    orderNumber: string;
    total: number;
    paidAt: number;
    canRetry: boolean;
  }>;
}

/**
 * The paid orders that have no receipt yet, and a retry (row 713), the admin list's twin. Nothing renders when there are none;
 * an unknown state says it could not check (row 4067). Which orders the retry can still reach comes from the API per order.
 */
export function MissingReceipts({
  storeId,
  canRetry,
  pageReady,
  refreshKey,
}: {
  storeId: string;
  canRetry: boolean;
  /** The order list has answered. This list is asked for only then: it reads every paid order, the page must not wait for it. */
  pageReady: boolean;
  /** Changes after an action that can change the list (mark paid). */
  refreshKey: number;
}) {
  const { t: messages, locale } = useLanguage();
  const t = messages.missingReceipts;
  const { notify } = useToast();
  const listId = useId();
  // null until the first answer; 'unknown' when the read failed or carried no count, which is not "none missing"
  const [data, setData] = useState<MissingReceiptsData | 'unknown' | null>(null);
  const [open, setOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [reading, setReading] = useState(false);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    const res = await apiGet<MissingReceiptsData>(
      `/api/v1/stores/${storeId}/orders/receipts/pending`
    ).catch(() => null);
    const read = res && !res.error && typeof res.data?.total === 'number' ? res.data : 'unknown';
    if (mine === seq.current) setData(read);
  }, [storeId]);

  // Stays on once the page was ready: a filter or page change of the order list does not read this list again.
  const [started, setStarted] = useState(pageReady);
  if (pageReady && !started) setStarted(true);
  useEffect(() => {
    if (started) void load();
  }, [started, load, refreshKey]);

  const retry = async () => {
    setRetrying(true);
    try {
      const { data: done, error } = await apiPost<{ issued: number; failed: number }>(
        `/api/v1/stores/${storeId}/orders/receipts/retry`,
        {}
      );
      if (error || !done) notify(t.retryFailed, 'error');
      else if (done.failed > 0)
        notify(`${fmt(t.stillMissing, { count: done.failed })} ${t.stillMissingNote}`, 'error');
      else notify(fmt(t.issued, { count: done.issued }), 'success');
      await load();
    } catch {
      notify(t.retryFailed, 'error');
    } finally {
      setRetrying(false);
    }
  };

  if (data === 'unknown')
    return (
      <section className="mb-4 rounded-2xl border border-border bg-card p-4" role="status">
        <p className="text-sm text-muted-foreground">{t.loadFailed}</p>
        <button
          type="button"
          disabled={reading}
          aria-busy={reading || undefined}
          onClick={() => {
            setReading(true);
            void load().finally(() => setReading(false));
          }}
          className="mt-3 inline-flex h-12 w-full items-center justify-center rounded-xl border border-border bg-card px-4 text-sm font-semibold text-foreground active:bg-muted/60 disabled:opacity-50"
        >
          {messages.orders.retry}
        </button>
      </section>
    );
  if (!data?.total) return null;
  const orders = data.orders ?? [];
  const retryable = data.retryable ?? 0;
  const outOfReach = data.total - retryable;

  return (
    <section
      className="mb-4 rounded-2xl border border-border bg-card p-4"
      aria-labelledby={`${listId}-title`}
      data-testid="missing-receipts"
    >
      <h2 id={`${listId}-title`} className="text-base font-semibold text-foreground">
        {fmt(t.title, { count: data.total })}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {retryable > 0 && t.body}
        {retryable > 0 && outOfReach > 0 && ' '}
        {outOfReach > 0 && fmt(t.outOfReach, { count: outOfReach, days: data.retryWindowDays })}
      </p>
      <div className="mt-3 flex gap-2">
        {canRetry && retryable > 0 && (
          <button
            type="button"
            disabled={retrying}
            aria-busy={retrying || undefined}
            onClick={retry}
            className="inline-flex h-12 flex-1 items-center justify-center rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground active:opacity-80 disabled:opacity-50"
          >
            {retrying ? t.retrying : t.retry}
          </button>
        )}
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(o => !o)}
          className="inline-flex h-12 flex-1 items-center justify-center rounded-xl border border-border bg-card px-4 text-sm font-semibold text-foreground active:bg-muted/60"
        >
          {open ? t.hide : t.show}
        </button>
      </div>
      <div id={listId} hidden={!open}>
        <ul className="mt-3 divide-y divide-border border-t border-border">
          {orders.map(o => (
            <li key={o.id}>
              <Link
                href={`/orders/${o.id}?store=${storeId}`}
                className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-0.5 py-2 text-sm active:bg-muted/60"
              >
                <bdi className="font-semibold text-foreground underline underline-offset-4">
                  {o.orderNumber}
                </bdi>
                <span className="tabular-nums text-foreground">{formatMoney(o.total)}</span>
                <span className="text-muted-foreground">
                  {fmt(t.paidOn, {
                    date: formatDateTime(new Date(o.paidAt).toISOString(), locale),
                  })}
                </span>
                {!o.canRetry && <span className="text-warning-ink">{t.tooOld}</span>}
              </Link>
            </li>
          ))}
        </ul>
        {data.total > orders.length && (
          <p className="border-t border-border pt-3 text-sm text-muted-foreground">
            {fmt(t.newestOnly, { shown: orders.length, total: data.total })}
          </p>
        )}
      </div>
    </section>
  );
}
