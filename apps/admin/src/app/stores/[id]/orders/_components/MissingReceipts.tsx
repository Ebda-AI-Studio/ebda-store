'use client';

import { useCallback, useEffect, useId, useState } from 'react';
import Link from 'next/link';
import { useToast } from '@ebda/ui';
import { Button, buttonVariants } from '@/components/ui/Button';
import { ContactEbdaButton } from '@/components/support/ContactEbdaDialog';
import { useLatestRequest } from '@/hooks/useLatestRequest';
import { apiGet, apiPost } from '@/lib/api';
import { formatDate, formatPrice } from '@/lib/format';
import { useT } from '@/i18n/useT';

interface MissingReceiptsData {
  retryWindowDays: number;
  /** Absent when the API could not read the state: then nothing is shown, never a 0. */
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
 * The paid orders that have no receipt yet, and a retry (row 713). Nothing renders when there are none or when the state is
 * unknown. Which orders the retry can still reach comes from the API per order; this file holds no date rule of its own.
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
  /** Bumped by the page after an action that can change the list (mark paid). */
  refreshKey: number;
}) {
  const t = useT('orders.list.missingReceipts');
  const { success, error: showError } = useToast();
  const listId = useId();
  const [data, setData] = useState<MissingReceiptsData | null>(null);
  const [open, setOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const beginRequest = useLatestRequest();

  const load = useCallback(async () => {
    const isLatest = beginRequest();
    const res = await apiGet<MissingReceiptsData>(
      `/api/v1/stores/${storeId}/orders/receipts/pending`
    ).catch(() => null);
    if (isLatest()) setData(res && !res.error ? (res.data ?? null) : null);
  }, [storeId, beginRequest]);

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
      if (error || !done) showError(t('retryFailed'));
      else if (done.failed > 0)
        showError(t('stillMissing', { count: done.failed }), t('stillMissingNote'));
      else success(t('issued', { count: done.issued }));
      await load();
    } catch {
      showError(t('retryFailed'));
    } finally {
      setRetrying(false);
    }
  };

  if (!data?.total) return null;
  const orders = data.orders ?? [];
  const retryable = data.retryable ?? 0;
  const outOfReach = data.total - retryable;

  return (
    <section
      className="mb-6 rounded-md border bg-card p-4"
      aria-labelledby={`${listId}-title`}
      data-testid="missing-receipts"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 max-w-prose">
          <h2 id={`${listId}-title`} className="text-base font-semibold text-foreground">
            {t('title', { count: data.total })}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {retryable > 0 && t('body')}
            {retryable > 0 && outOfReach > 0 && ' '}
            {outOfReach > 0 && t('outOfReach', { count: outOfReach, days: data.retryWindowDays })}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="ghost"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen(o => !o)}
          >
            {open ? t('hide') : t('show')}
          </Button>
          {canRetry && retryable > 0 && (
            <Button type="button" variant="outline" isLoading={retrying} onClick={retry}>
              {t('retry')}
            </Button>
          )}
          {outOfReach > 0 && <ContactEbdaButton topic="orders" />}
        </div>
      </div>
      <div id={listId} hidden={!open}>
        <ul className="mt-3 divide-y border-t">
          {orders.map(o => (
            <li key={o.id} className="flex flex-wrap items-center gap-x-4 py-1 text-sm">
              <Link
                href={`/stores/${storeId}/orders/${o.id}`}
                className={buttonVariants({ variant: 'link' })}
              >
                <bdi>{o.orderNumber}</bdi>
              </Link>
              <span className="tabular-nums text-foreground">{formatPrice(o.total)}</span>
              <span className="text-muted-foreground">
                {t('paidOn', { date: formatDate(new Date(o.paidAt).toISOString()) })}
              </span>
              {!o.canRetry && <span className="text-warning-ink">{t('tooOld')}</span>}
            </li>
          ))}
        </ul>
        {data.total > orders.length && (
          <p className="border-t pt-3 text-sm text-muted-foreground">
            {t('newestOnly', { shown: orders.length, total: data.total })}
          </p>
        )}
      </div>
    </section>
  );
}
