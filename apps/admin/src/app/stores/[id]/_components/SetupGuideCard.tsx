'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ChevronRight, CircleCheck } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/Button';
import { FIELD_CLASSES } from '@/components/ui/tokens';
import {
  SETUP_GUIDE_ITEMS,
  type SetupGuideItemState,
  type SetupGuideKey,
  type SetupGuideState,
} from '@ebda/shared';
import { apiGet, apiPut } from '../../../../lib/api';
import { useT } from '@/i18n/useT';

/**
 * Setup card, the FIRST block of the store dashboard while required steps remain (brief B3.1). Every row's `done`
 * comes from the API, which derives it from real store data (products, logo/colour, shipping zones, ...); only
 * `payment`, `domain` and `share` can be ticked by hand. Hiding the card persists on the store, not in the browser.
 * The first open required row is the "next step": it carries the page's one gold button, so the page header's
 * primary drops to outline while `onVisibleChange(true)` is in force.
 */
export function SetupGuideCard({
  storeId,
  storeUrl,
  closed = false,
  onVisibleChange,
}: {
  storeId: string;
  storeUrl: string;
  /** Not published yet: it cannot be until delivery is decided, and the warning says so. */
  closed?: boolean;
  /** True while the full card (not the success row, not hidden) is on screen. */
  onVisibleChange?: (visible: boolean) => void;
}) {
  const t = useT('onboarding.setupGuide');
  const [guide, setGuide] = useState<SetupGuideState | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');

  const base = `/api/v1/stores/${storeId}/setup-guide`;

  const load = useCallback(async () => {
    const { data, error } = await apiGet<SetupGuideState>(base);
    if (error || !data) setFailed(true);
    else setGuide(data);
  }, [base]);

  useEffect(() => {
    load();
  }, [load]);

  const allRequiredDone = !!guide && guide.requiredDone === guide.requiredTotal;
  const fullCardVisible = !!guide && !guide.dismissed && !allRequiredDone;
  useEffect(() => {
    onVisibleChange?.(fullCardVisible);
  }, [fullCardVisible, onVisibleChange]);

  async function setManual(key: SetupGuideKey, done: boolean) {
    setBusy(key);
    const { data } = await apiPut<SetupGuideState>(`${base}/items/${key}`, { done });
    if (data) setGuide(data);
    setBusy(null);
  }

  async function setDismissed(dismissed: boolean) {
    setBusy('dismissed');
    const { data } = await apiPut<SetupGuideState>(`${base}/dismissed`, { dismissed });
    if (data) setGuide(data);
    setBusy(null);
  }

  async function copyLink(markShare: boolean) {
    setCopyState('idle');
    try {
      if (!navigator.clipboard) throw new Error('no clipboard');
      await navigator.clipboard.writeText(storeUrl);
    } catch {
      // Blocked or unavailable: say so, show the link to copy by hand, and do NOT mark "share" done.
      setCopyState('failed');
      return;
    }
    setCopyState('copied');
    window.setTimeout(() => setCopyState('idle'), 2500);
    if (markShare) void setManual('share', true);
  }

  if (failed) {
    return (
      <p role="alert" className="mb-6 text-sm text-muted-foreground">
        {t('loadFailed')}
      </p>
    );
  }
  if (!guide) return null;

  // C3: with no delivery rates the storefront cannot charge for delivery. This warning stays
  // visible even when the guide is hidden or otherwise finished, until a rate exists.
  const shippingMissing = guide.items.some(i => i.key === 'shipping' && !i.done);
  const shippingWarning = shippingMissing ? (
    <div
      role="alert"
      data-testid="shipping-missing-warning"
      className="mb-6 rounded-md border border-warning/40 bg-warning/10 p-4 text-sm text-foreground"
    >
      <p className="font-medium">{t('shippingWarning.title')}</p>
      <p className="mt-1 text-muted-foreground">
        {closed ? t('shippingWarning.bodyClosed') : t('shippingWarning.body')}
      </p>
      <Link
        href={`/stores/${storeId}/shipping`}
        className="mt-2 inline-flex min-h-11 items-center font-medium text-primary-ink underline"
      >
        {t('shippingWarning.cta')}
      </Link>
    </div>
  ) : null;

  if (guide.dismissed) {
    // Hidden after finishing: nothing. Hidden early: one quiet link to bring it back.
    return (
      <>
        {allRequiredDone ? null : (
          <div className="mb-6">
            <Button
              variant="link"
              size="sm"
              type="button"
              onClick={() => setDismissed(false)}
              disabled={busy === 'dismissed'}
            >
              {t('show')}
            </Button>
          </div>
        )}
        {shippingWarning}
      </>
    );
  }

  const copyFeedback = (
    <>
      <p role="status" className="sr-only">
        {copyState === 'copied' ? t('copied') : ''}
      </p>
      {copyState === 'copied' && (
        <p aria-hidden="true" className="mt-3 text-sm text-success-ink">
          {t('copied')}
        </p>
      )}
      {copyState === 'failed' && (
        <div role="alert" className="mt-3 text-sm text-foreground">
          <p>{t('copyFailed')}</p>
          <input
            readOnly
            aria-label={t('copyFieldLabel')}
            dir="ltr"
            value={storeUrl}
            onFocus={e => e.currentTarget.select()}
            className={FIELD_CLASSES}
          />
        </div>
      )}
    </>
  );

  const dismissButton = (
    <Button
      variant="ghost"
      size="sm"
      className="shrink-0 text-muted-foreground"
      type="button"
      onClick={() => setDismissed(true)}
      disabled={busy === 'dismissed'}
    >
      {t('dismiss')}
    </Button>
  );

  if (allRequiredDone) {
    // Replaced once by a single line, until it is hidden.
    return (
      <>
        <section
          id="setup-guide"
          data-testid="setup-guide-success"
          className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4"
        >
          <div className="flex min-w-0 items-center gap-3">
            <CircleCheck
              aria-hidden="true"
              strokeWidth={1.75}
              className="h-5 w-5 shrink-0 text-success-ink"
            />
            <p className="text-base font-medium text-foreground">{t('successTitle')}</p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" type="button" onClick={() => void copyLink(false)}>
              {t('successCopy')}
            </Button>
            {dismissButton}
          </div>
        </section>
        {copyFeedback}
        {shippingWarning}
      </>
    );
  }

  const nextKey = guide.items.find(i => !i.done && !i.optional)?.key;

  function rowMain(item: SetupGuideItemState, expanded: boolean): ReactNode {
    const title = t(`items.${item.key}.title` as Parameters<typeof t>[0]);
    // The payment line names InstaPay only when it is on.
    const descKey =
      item.key === 'payment' && guide?.instapayOn
        ? 'items.payment.descInstapay'
        : `items.${item.key}.desc`;
    const line = t(descKey as Parameters<typeof t>[0]);
    return (
      <>
        {item.done ? (
          <CircleCheck
            aria-hidden="true"
            strokeWidth={1.75}
            className="h-5 w-5 shrink-0 text-success-ink"
          />
        ) : (
          <span
            aria-hidden="true"
            className="h-5 w-5 shrink-0 rounded-full border-2 border-border"
          />
        )}
        <span className="min-w-0 flex-1">
          <span
            className={`block text-base font-medium ${item.done ? 'text-muted-foreground' : 'text-foreground'}`}
          >
            {title}
            {item.optional && (
              <span className="ms-2 inline-block whitespace-nowrap rounded-full bg-muted px-2 py-0.5 align-middle text-xs font-normal text-muted-ink">
                {t('optional')}
              </span>
            )}
            {item.done && <span className="sr-only"> {t('done')}</span>}
          </span>
          <span className="block text-sm text-muted-foreground">{line}</span>
        </span>
        {!expanded && (
          <ChevronRight
            aria-hidden="true"
            strokeWidth={1.75}
            className="h-5 w-5 shrink-0 text-muted-foreground rtl:-scale-x-100"
          />
        )}
      </>
    );
  }

  const rowClass =
    'flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-md py-2 text-start transition-colors duration-150 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background';

  return (
    <>
      <section
        id="setup-guide"
        aria-labelledby="setup-guide-title"
        className="mb-6 scroll-mt-20 rounded-lg border border-border bg-card p-4 md:p-6"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 id="setup-guide-title" className="text-lg font-semibold text-foreground">
            {t('title')}
          </h2>
          <div className="flex shrink-0 items-center gap-2">
            <span className="text-sm text-muted-foreground tabular-nums">
              {t('progress', { done: guide.requiredDone, total: guide.requiredTotal })}
            </span>
            {dismissButton}
          </div>
        </div>

        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={guide.requiredTotal}
          aria-valuenow={guide.requiredDone}
          aria-label={t('progress', { done: guide.requiredDone, total: guide.requiredTotal })}
          className="mt-3 flex gap-1"
        >
          {Array.from({ length: guide.requiredTotal }, (_, i) => (
            <span
              key={i}
              data-segment={i < guide.requiredDone ? 'done' : 'open'}
              className={`h-1 flex-1 rounded-full ${i < guide.requiredDone ? 'bg-primary' : 'bg-muted'}`}
            />
          ))}
        </div>

        <ul className="mt-3 divide-y divide-border">
          {guide.items.map(item => {
            const def = SETUP_GUIDE_ITEMS.find(d => d.key === item.key)!;
            const expanded = item.key === nextKey;
            const action = t(`items.${item.key}.action` as Parameters<typeof t>[0]);
            const href = `/stores/${storeId}/${def.href}`;
            const main = rowMain(item, expanded);
            // Same availability as before the redesign: every manual, non-data row, any time.
            const showManual = item.manual && item.key !== 'share' && !item.fromData;

            let rowEl: ReactNode;
            let actionEl: ReactNode = null;
            if (item.key === 'share') {
              rowEl = (
                <button
                  type="button"
                  data-ui="row"
                  className={rowClass}
                  onClick={() => void copyLink(!item.done)}
                >
                  {main}
                </button>
              );
              actionEl = (
                <Button type="button" onClick={() => void copyLink(!item.done)}>
                  {action}
                </Button>
              );
            } else if (item.key === 'test_order') {
              rowEl = (
                <a
                  href={storeUrl}
                  target="_blank"
                  rel="noreferrer"
                  data-ui="row"
                  className={rowClass}
                >
                  {main}
                </a>
              );
              actionEl = (
                <a href={storeUrl} target="_blank" rel="noreferrer" className={buttonVariants({})}>
                  {action}
                </a>
              );
            } else {
              rowEl = (
                <Link href={href} data-ui="row" className={rowClass}>
                  {main}
                </Link>
              );
              actionEl = (
                <Link href={href} className={buttonVariants({})}>
                  {action}
                </Link>
              );
            }

            return (
              <li
                key={item.key}
                data-key={item.key}
                data-done={item.done}
                data-next={expanded ? 'true' : undefined}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1"
              >
                {rowEl}
                {(expanded || showManual) && (
                  <span className="ms-8 flex shrink-0 items-center gap-2 sm:ms-0">
                    {expanded && actionEl}
                    {showManual && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="shrink-0 text-muted-foreground"
                        disabled={busy === item.key}
                        onClick={() => setManual(item.key, !item.done)}
                      >
                        {item.done ? t('markUndone') : t('markDone')}
                      </Button>
                    )}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
        {copyFeedback}
      </section>
      {shippingWarning}
    </>
  );
}
