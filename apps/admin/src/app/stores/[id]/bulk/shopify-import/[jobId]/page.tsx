'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { AdminLayout } from '../../../../../../components/AdminLayout';
import { useRequireFeature } from '../../../../../../hooks/useRequireFeature';
import { ImportDetails } from '../_components/ImportDetails';
import { PublishDone, PublishStep, type Outcome } from '../_components/PublishStep';
import { RemovedList } from '../_components/RemovedList';
import { UndoDone, UndoStep } from '../_components/UndoStep';
import { PUBLISHED_FLAG, codeKey, isIncomplete } from '../_lib/codes';
import {
  RUNNING_STATUSES,
  cancelJob,
  getJob,
  listAllItems,
  type Item,
  type Job,
  type UndoResult,
} from '../_lib/api';

const POLL_MS = 3000;
/** Reads that fail this many times in a row stop the polling and offer a retry (the import itself keeps running). */
const MAX_POLL_FAILS = 3;

export default function ShopifyImportJobPage() {
  const { gate } = useRequireFeature('bulk_operations');
  const params = useParams();
  const router = useRouter();
  const storeId = params?.id as string;
  const jobId = params?.jobId as string;
  const t = useT('bulk.shopifyImport');

  const [job, setJob] = useState<Job | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [interrupted, setInterrupted] = useState(false);
  const [products, setProducts] = useState<Item[] | null>(null);
  const [extras, setExtras] = useState<{
    collections: number;
    pages: number;
    collectionsAlready: number;
    pagesAlready: number;
    collectionsIncomplete: number;
    pagesIncomplete: number;
  } | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const [stopBusy, setStopBusy] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  /** This import still holds a product it made and never published. An undo deletes only products, so nothing else counts. */
  const [canUndo, setCanUndo] = useState(false);
  const [undone, setUndone] = useState<UndoResult | null>(null);
  const fails = useRef(0);

  const refresh = useCallback(async () => {
    const r = await getJob(storeId, jobId);
    if (r.error) {
      fails.current += 1;
      if (job === null && fails.current >= 1) setLoadError(codeKey(t, 'errors', r.error.code));
      if (fails.current >= MAX_POLL_FAILS) setInterrupted(true);
      return;
    }
    fails.current = 0;
    setInterrupted(false);
    setLoadError(null);
    setJob(r.data);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `job` is only read to tell a first load from a later poll
  }, [storeId, jobId, t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const running = job ? RUNNING_STATUSES.has(job.status) : false;
  useEffect(() => {
    if (!running || interrupted) return;
    const id = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(id);
  }, [running, interrupted, refresh]);

  const settled = job !== null && !running;
  const loadItems = useCallback(async () => {
    const [p, c, g] = await Promise.all([
      listAllItems(storeId, jobId, 'product'),
      listAllItems(storeId, jobId, 'collection'),
      listAllItems(storeId, jobId, 'page'),
    ]);
    if (p.error) return setLoadError(codeKey(t, 'errors', p.error.code));
    setProducts(p.data);
    setCanUndo(p.data.some(i => i.status === 'created' && !i.flags.includes(PUBLISHED_FLAG)));
    const made = (rows: Item[] | null) => (rows ?? []).filter(i => i.status === 'created').length;
    const already = (rows: Item[] | null) =>
      (rows ?? []).filter(i => i.status === 'skipped' && i.reasonCode === 'ALREADY_IMPORTED')
        .length;
    const kept = (rows: Item[] | null) =>
      (rows ?? []).filter(i => i.status === 'created' && isIncomplete(i.flags)).length;
    setExtras({
      collections: made(c.data),
      pages: made(g.data),
      collectionsAlready: already(c.data),
      pagesAlready: already(g.data),
      collectionsIncomplete: kept(c.data),
      pagesIncomplete: kept(g.data),
    });
  }, [storeId, jobId, t]);

  useEffect(() => {
    if (settled && products === null) void loadItems();
  }, [settled, products, loadItems]);

  async function onStop() {
    setStopBusy(true);
    setStopError(null);
    const r = await cancelJob(storeId, jobId);
    setStopBusy(false);
    setConfirmStop(false);
    // NOT_CANCELLABLE means it finished by itself a moment ago: the reload below shows the real state.
    if (r.error && r.error.code !== 'NOT_CANCELLABLE')
      setStopError(codeKey(t, 'errors', r.error.code));
    await refresh();
  }

  const created = useMemo(() => (products ?? []).filter(p => p.status === 'created'), [products]);
  const drafts = useMemo(
    () =>
      created.filter(
        p =>
          !isIncomplete(p.flags) &&
          !p.flags.includes('ZERO_PRICE') &&
          !p.flags.includes(PUBLISHED_FLAG)
      ),
    [created]
  );
  const publishedBefore = useMemo(
    () => created.filter(p => p.flags.includes(PUBLISHED_FLAG)).length,
    [created]
  );

  if (gate) return gate;

  const back = (
    <Button
      variant="outline"
      size="lg"
      onClick={() => router.push(`/stores/${storeId}/bulk?tab=shopify`)}
    >
      {t('back')}
    </Button>
  );
  const title = t('page.title');

  if (!job) {
    return (
      <AdminLayout title={title} actions={back}>
        {loadError ? (
          <div role="alert" className="page-reading space-y-3 text-sm text-destructive-ink">
            <p>{t(loadError)}</p>
            <Button variant="outline" size="lg" onClick={() => void refresh()}>
              {t('retry')}
            </Button>
          </div>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {t('loading')}
          </p>
        )}
      </AdminLayout>
    );
  }

  const counts = job.counts ?? {};
  const handled =
    (job.itemCounts.created ?? 0) + (job.itemCounts.skipped ?? 0) + (job.itemCounts.failed ?? 0);
  const total = counts.discovered ?? 0;
  const madeDrafts = job.itemCounts.created ?? 0;

  return (
    <AdminLayout title={title} subtitle={job.sourceHost} actions={back}>
      <div className="page-reading space-y-8">
        {interrupted && (
          <div role="alert" className="space-y-2 text-sm text-foreground">
            <p>{t('interrupted')}</p>
            <Button
              variant="outline"
              size="lg"
              onClick={() => {
                fails.current = 0;
                setInterrupted(false);
                void refresh();
              }}
            >
              {t('retry')}
            </Button>
          </div>
        )}

        {running ? (
          <section role="status" aria-live="polite" className="space-y-4">
            <h3 className="text-lg font-semibold text-foreground">
              {job.status === 'queued' ? t('progress.queued') : t('progress.title')}
            </h3>
            {total > 0 ? (
              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={total}
                aria-valuenow={Math.min(handled, total)}
                aria-label={t('progress.aria')}
                className="h-3 overflow-hidden rounded-full bg-muted"
              >
                <div
                  className="h-full bg-primary transition-[width] duration-500"
                  style={{ width: `${Math.min(100, Math.round((handled / total) * 100))}%` }}
                />
              </div>
            ) : (
              <div
                role="progressbar"
                aria-label={t('progress.aria')}
                className="h-3 overflow-hidden rounded-full bg-muted"
              >
                <div className="h-full w-1/3 bg-primary motion-safe:animate-pulse" />
              </div>
            )}
            <p className="text-sm text-foreground">
              {total > 0
                ? t('progress.counts', { done: Math.min(handled, total), total })
                : t('progress.countsUnknown', { done: handled })}
            </p>
            <p className="text-sm text-muted-foreground">{t('progress.safeToClose')}</p>
            <p className="text-sm text-muted-foreground">{t('draftNotice')}</p>

            {confirmStop ? (
              <div
                role="alertdialog"
                aria-labelledby="stop-q"
                className="space-y-3 rounded-md border p-4"
              >
                <p id="stop-q" className="text-sm text-foreground">
                  {t('stop.question')}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="destructive"
                    size="lg"
                    onClick={() => void onStop()}
                    disabled={stopBusy}
                  >
                    {t('stop.yes')}
                  </Button>
                  <Button variant="outline" size="lg" onClick={() => setConfirmStop(false)}>
                    {t('stop.no')}
                  </Button>
                </div>
              </div>
            ) : (
              <Button variant="outline" size="lg" onClick={() => setConfirmStop(true)}>
                {t('stop.button')}
              </Button>
            )}
            {stopError && (
              <p role="alert" className="text-sm text-destructive-ink">
                {t(stopError)}
              </p>
            )}
          </section>
        ) : (
          <>
            <section role="status" className="space-y-2" aria-labelledby="result-title">
              <h3 id="result-title" className="text-lg font-semibold text-foreground">
                {t(`result.title.${job.status}`)}
              </h3>
              {job.errorCode && (
                <p className="text-sm text-foreground">
                  {t(codeKey(t, 'jobErrors', job.errorCode))}
                </p>
              )}
              <p className="text-sm text-foreground">
                {madeDrafts === 0 && (job.itemCounts.undone ?? 0) > 0
                  ? t('undo.already')
                  : job.status === 'done'
                    ? t('result.publishedBody', { count: madeDrafts })
                    : t('result.draftsBody', { count: madeDrafts })}
              </p>
              <ul className="space-y-1 text-sm text-muted-foreground">
                {(counts.skipped ?? 0) > 0 && (
                  <li>{t('result.skipped', { count: counts.skipped ?? 0 })}</li>
                )}
                {(counts.failed ?? 0) > 0 && (
                  <li>{t('result.failed', { count: counts.failed ?? 0 })}</li>
                )}
                {extras && extras.collections > 0 && (
                  <li>{t('result.collections', { count: extras.collections })}</li>
                )}
                {extras && extras.pages > 0 && (
                  <li>{t('result.pages', { count: extras.pages })}</li>
                )}
                {extras && extras.collectionsAlready > 0 && (
                  <li>{t('result.collectionsAlready', { count: extras.collectionsAlready })}</li>
                )}
                {extras && extras.pagesAlready > 0 && (
                  <li>{t('result.pagesAlready', { count: extras.pagesAlready })}</li>
                )}
                {extras && extras.collectionsIncomplete > 0 && (
                  <li>
                    {t('result.collectionsIncomplete', { count: extras.collectionsIncomplete })}
                  </li>
                )}
                {extras && extras.pagesIncomplete > 0 && (
                  <li>{t('result.pagesIncomplete', { count: extras.pagesIncomplete })}</li>
                )}
                {publishedBefore > 0 && (
                  <li>{t('result.alreadyPublished', { count: publishedBefore })}</li>
                )}
              </ul>
            </section>

            {stopError && (
              <p role="alert" className="text-sm text-destructive-ink">
                {t(stopError)}
              </p>
            )}

            {undone && <UndoDone result={undone} />}

            {products === null ? (
              loadError ? (
                <div role="alert" className="space-y-3 text-sm text-destructive-ink">
                  <p>{t(loadError)}</p>
                  <Button variant="outline" size="lg" onClick={() => void loadItems()}>
                    {t('retry')}
                  </Button>
                </div>
              ) : (
                <p role="status" className="text-sm text-muted-foreground">
                  {t('loading')}
                </p>
              )
            ) : (
              <>
                {madeDrafts > 0 && job.status !== 'done' && (
                  <section aria-labelledby="next-title" className="space-y-2">
                    <h3 id="next-title" className="text-lg font-semibold text-foreground">
                      {t('next.title')}
                    </h3>
                    <ol className="list-decimal space-y-1 ps-5 text-sm text-foreground">
                      <li>
                        {t('next.stock', { count: job.needsStock })}{' '}
                        <Link
                          href={`/stores/${storeId}/products`}
                          className="inline-flex min-h-[48px] items-center font-medium text-primary-ink underline underline-offset-4"
                        >
                          {t('next.stockLink')}
                        </Link>
                      </li>
                      <li>{t('next.review')}</li>
                      <li>{t('next.publish')}</li>
                    </ol>
                  </section>
                )}

                {outcome ? (
                  <PublishDone storeId={storeId} outcome={outcome} />
                ) : (
                  job.status !== 'done' &&
                  !(undone && drafts.length === 0) && (
                    <PublishStep
                      storeId={storeId}
                      job={job}
                      drafts={drafts}
                      onPublished={o => {
                        setOutcome(o);
                        void refresh();
                      }}
                    />
                  )
                )}

                <ImportDetails products={products} />

                {(undone || (job.itemCounts.undone ?? 0) > 0) && (
                  <RemovedList
                    storeId={storeId}
                    jobId={jobId}
                    onRestored={() => {
                      setProducts(null); // read again: what came back returns to the lists
                      void refresh();
                    }}
                  />
                )}

                {canUndo && !undone && (
                  <UndoStep
                    storeId={storeId}
                    jobId={jobId}
                    onUndone={result => {
                      setUndone(result);
                      setOutcome(null);
                      setProducts(null); // read again: what was deleted leaves the lists
                      void refresh();
                    }}
                  />
                )}
              </>
            )}
          </>
        )}
      </div>
    </AdminLayout>
  );
}
