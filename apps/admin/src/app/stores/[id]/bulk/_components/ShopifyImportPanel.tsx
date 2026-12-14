'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { Field, fieldControlClasses } from '@/components/ui/Field';
import { useT } from '@/i18n/useT';
import { CheckRow } from '../shopify-import/_components/CheckRow';
import { codeKey } from '../shopify-import/_lib/codes';
import {
  RUNNING_STATUSES,
  listJobs,
  previewShop,
  startImport,
  type JobSummary,
  type Preview,
} from '../shopify-import/_lib/api';

/** A web address, not copy: the same in every language. */
const ADDRESS_EXAMPLE = 'myshop.com';

/**
 * "From your Shopify shop" tab: paste the address, see what was found (nothing is written yet), tick that the shop is yours,
 * start. Past and running imports are listed below so a closed page never loses one.
 */
export function ShopifyImportPanel({ storeId }: { storeId: string }) {
  const t = useT('bulk.shopifyImport');
  const router = useRouter();
  const [url, setUrl] = useState('');
  const [checking, setChecking] = useState(false);
  const [starting, setStarting] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [owns, setOwns] = useState(false);
  const [withCollections, setWithCollections] = useState(true);
  const [withPages, setWithPages] = useState(true);
  const [jobs, setJobs] = useState<JobSummary[] | null>(null);
  const [jobsFailed, setJobsFailed] = useState(false);

  const refreshJobs = useCallback(async () => {
    const r = await listJobs(storeId);
    if (r.error) {
      setJobsFailed(true);
      return;
    }
    setJobsFailed(false);
    setJobs(r.data.jobs);
  }, [storeId]);

  useEffect(() => {
    void refreshJobs();
  }, [refreshJobs]);

  const running = jobs?.find(j => RUNNING_STATUSES.has(j.status)) ?? null;
  const openHref = (id: string) => `/stores/${storeId}/bulk/shopify-import/${id}`;

  async function onCheck() {
    setError(null);
    setPreview(null);
    setOwns(false);
    setChecking(true);
    const r = await previewShop(storeId, url.trim());
    setChecking(false);
    if (r.error) return setError(codeKey(t, 'errors', r.error.code));
    setPreview(r.data);
  }

  async function onStart() {
    setError(null);
    setStarting(true);
    const r = await startImport(storeId, url.trim(), {
      collections: withCollections,
      pages: withPages,
    });
    if (r.error) {
      setStarting(false);
      if (r.error.code === 'SHOPIFY_IMPORT_BUSY') void refreshJobs();
      return setError(codeKey(t, 'errors', r.error.code));
    }
    router.push(openHref(r.data.jobId));
  }

  const currencyLine = (p: Preview) =>
    p.currency === 'EGP'
      ? t('found.currencyEgp')
      : p.currency
        ? t('found.currencyOther', { currency: p.currency })
        : t('found.currencyUnknown');

  return (
    <div className="page-reading space-y-8">
      {running && (
        <div role="status" className="rounded-md border border-primary/40 bg-card p-5">
          <p className="font-semibold text-foreground">{t('running.title')}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {t('running.body', { host: running.sourceHost })}
          </p>
          <Link
            href={openHref(running.id)}
            className="mt-3 inline-flex min-h-[48px] items-center text-sm font-medium text-primary-ink underline-offset-4 hover:underline"
          >
            {t('running.open')}
          </Link>
        </div>
      )}

      <section className="space-y-4">
        <div>
          <h3 className="text-lg font-semibold text-foreground">{t('title')}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{t('intro')}</p>
        </div>

        <form
          className="space-y-3"
          onSubmit={e => {
            e.preventDefault();
            if (url.trim() && !checking) void onCheck();
          }}
        >
          <Field label={t('addressLabel')} hint={t('addressHint')} htmlFor="shopify-url">
            <input
              id="shopify-url"
              type="text"
              inputMode="url"
              dir="ltr"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder={ADDRESS_EXAMPLE}
              value={url}
              onChange={e => {
                setUrl(e.target.value);
                setPreview(null);
                setError(null);
              }}
              className={fieldControlClasses('h-12')}
            />
          </Field>
          <Button
            type="submit"
            size="lg"
            disabled={!url.trim() || checking}
            aria-describedby={url.trim() ? undefined : 'check-needs-address'}
          >
            {checking ? t('checking') : t('check')}
          </Button>
          {!url.trim() && (
            <p id="check-needs-address" className="text-sm text-muted-foreground">
              {t('checkNeedsAddress')}
            </p>
          )}
        </form>

        {error && (
          <div role="alert" className="text-sm text-destructive-ink">
            <p>{t(error)}</p>
            {error === 'errors.SHOPIFY_IMPORT_BUSY' && running && (
              <Link
                href={openHref(running.id)}
                className="inline-flex min-h-[48px] items-center font-medium underline underline-offset-4"
              >
                {t('running.open')}
              </Link>
            )}
          </div>
        )}
      </section>

      {preview && (
        <section className="space-y-4" aria-labelledby="found-title">
          <h3 id="found-title" className="text-lg font-semibold text-foreground">
            {t('found.title', { name: preview.shopName })}
          </h3>
          <ul className="space-y-1.5 text-sm text-foreground">
            <li>
              {preview.productCount === null
                ? t('found.productsUnknown')
                : t('found.products', { count: preview.productCount })}
            </li>
            <li>{currencyLine(preview)}</li>
            <li className="text-muted-foreground">{t('found.extras')}</li>
          </ul>

          {preview.planLimit.overCap && preview.planLimit.maxProducts !== null && (
            <p role="status" className="text-sm text-warning-ink">
              {t('found.overCap', { max: preview.planLimit.maxProducts })}
            </p>
          )}

          {preview.samples.length > 0 && (
            <ul className="divide-y rounded-md border bg-card" aria-label={t('found.samplesAria')}>
              {preview.samples.map((s, i) => (
                <li key={`${s.title}-${i}`} className="flex items-center gap-3 p-3 text-sm">
                  {s.image ? (
                    <img
                      src={s.image}
                      alt=""
                      loading="lazy"
                      className="h-12 w-12 shrink-0 rounded-md object-cover"
                    />
                  ) : (
                    <span className="h-12 w-12 shrink-0 rounded-md bg-muted" aria-hidden="true" />
                  )}
                  <span className="min-w-0 flex-1 truncate text-foreground">{s.title}</span>
                  {s.price && (
                    <span dir="ltr" className="shrink-0 text-muted-foreground tabular-nums">
                      {preview.currency ? `${s.price} ${preview.currency}` : s.price}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}

          <div>
            <CheckRow id="inc-collections" checked={withCollections} onChange={setWithCollections}>
              {t('includeCollections')}
            </CheckRow>
            <CheckRow id="inc-pages" checked={withPages} onChange={setWithPages}>
              {t('includePages')}
            </CheckRow>
            <CheckRow id="owns" checked={owns} onChange={setOwns}>
              {t('ownership')}
            </CheckRow>
          </div>

          <p className="text-sm text-muted-foreground">{t('draftNotice')}</p>
          <Button
            size="lg"
            onClick={() => void onStart()}
            disabled={!owns || starting}
            aria-describedby={owns ? undefined : 'start-needs-ownership'}
          >
            {starting ? t('starting') : t('start')}
          </Button>
          {!owns && (
            <p id="start-needs-ownership" className="text-sm text-muted-foreground">
              {t('startNeedsOwnership')}
            </p>
          )}
        </section>
      )}

      <section>
        <h3 className="mb-2 text-sm font-semibold text-foreground">{t('jobsTitle')}</h3>
        {jobsFailed ? (
          <p role="alert" className="text-sm text-destructive-ink">
            {t('jobsFailed')}{' '}
            <Button variant="link" size="lg" onClick={() => void refreshJobs()}>
              {t('retry')}
            </Button>
          </p>
        ) : jobs === null ? (
          <p className="text-sm text-muted-foreground" role="status">
            {t('loading')}
          </p>
        ) : jobs.length === 0 ? (
          <p className="rounded-md border bg-card p-4 text-sm text-muted-foreground">
            {t('noJobs')}
          </p>
        ) : (
          <ul className="divide-y rounded-md border bg-card">
            {jobs.slice(0, 5).map(j => (
              <li key={j.id}>
                <Link
                  href={openHref(j.id)}
                  className="flex min-h-[48px] flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm hover:bg-accent"
                >
                  <span className="font-medium text-foreground" dir="ltr">
                    {j.sourceHost}
                  </span>
                  <span className="text-muted-foreground">{t(`status.${j.status}`)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
