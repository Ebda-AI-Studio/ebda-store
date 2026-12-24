'use client';

import { storeDeletionHeld } from '@ebda/shared';
import { useCallback, useEffect, useState } from 'react';
import { storeIsoDay } from '@/lib/store-time';
import { Input, Modal, useToast } from '@ebda/ui';
import { Button } from '@/components/ui/Button';
import { useLocale } from 'next-intl';
import { useT } from '@/i18n/useT';
import { apiDelete, apiFetch, apiGet, apiPost } from '@/lib/api';
import { useInlineFormGuard } from '@/hooks/useInlineFormGuard';

/**
 * Owner self-service store lifecycle (gap A11): export every table, delete the store (typed slug + single-use token +
 * 14-day cooling-off) or cancel a scheduled deletion. Renders nothing for anyone who is not the store owner (the API answers
 * 403 OWNER_ONLY to the status read, and enforces the same on every action; this is only the UI mirror).
 * The super-admin delete (stores list / dashboard danger zone) is a separate, immediate path.
 */
interface DeletionRequest {
  id: string;
  state: 'pending' | 'executing' | 'cancelled' | 'executed';
  executeAfter: string;
  lastBlock?: { code: string };
}
interface Preview {
  slug: string;
  storeName: string;
  coolingOffDays: number;
  confirmToken: string;
  /** We suspended the store: the request is recorded and waits for a super admin (Ruling ACCOUNT-CLOSE-2). */
  heldByPlatform?: boolean;
}
interface Reason {
  code: string;
  message: string;
  details?: { paidUntil?: string };
}

export function slugMatches(typed: string, slug: string): boolean {
  return typed.length > 0 && typed === slug;
}

/** Every code the API can put on a refusal or on `lastBlock`; an unknown code reads as "held, support has it", never as another reason. */
const REASON_KEYS: Record<string, string> = {
  STORE_SUSPENDED_BY_PLATFORM: 'reasonSuspended',
  STORE_HAS_MONEY_IN_FLIGHT: 'reasonMoney',
  STORE_HAS_BILLED_SUBSCRIPTION: 'reasonBilling',
  STORE_IS_BILLING_PARENT: 'reasonParent',
  ERASURE_NOT_ENABLED: 'reasonErasureNotEnabled',
  FISCAL_ARCHIVE_FAILED: 'reasonFiscalArchive',
  EXECUTION_FAILED: 'reasonExecutionFailed',
  EXECUTION_EXHAUSTED: 'reasonExecutionExhausted',
};
const reasonKey = (code: string) => REASON_KEYS[code] ?? 'reasonUnknown';
/** The day in Cairo, as the API's refusal says it: the UTC date is a day early after 22:00 UTC. */
const cairoDay = (iso: string, locale: string) =>
  new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', {
    timeZone: 'Africa/Cairo',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(iso));

export function OwnerStoreLifecycle({ storeId }: { storeId: string }) {
  const t = useT('storeLifecycle');
  const locale = useLocale();
  const { success: toastSuccess } = useToast();
  const [visible, setVisible] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [request, setRequest] = useState<DeletionRequest | null>(null);
  // The platform suspended the store and this viewer is the super admin who may let the deletion go ahead.
  const [canRelease, setCanRelease] = useState(false);
  const [open, setOpen] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [reasons, setReasons] = useState<Reason[]>([]);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exportMsg, setExportMsg] = useState<string | null>(null);

  // The typed store address is the only thing a merchant can lose here: the dialog closes on a link click, Back or a
  // sign-out, and the typed slug is not saved anywhere until the deletion is requested.
  const { markClean } = useInlineFormGuard(open, { typed }, request?.id ?? null);

  const base = `/api/v1/stores/${storeId}`;
  // LEGAL-STOP-1223: a request is only recorded while the hold is on, so no screen gives a date.
  const held = storeDeletionHeld();

  const loadStatus = useCallback(async () => {
    const { data, error: err } = await apiGet<{
      request: DeletionRequest | null;
      isOwner: boolean;
      canRelease?: boolean;
    }>(`${base}/deletion`);
    if (err || !data) {
      setVisible(false);
      setIsOwner(false);
      return;
    }
    const open =
      data.request && ['pending', 'executing'].includes(data.request.state) ? data.request : null;
    setRequest(open);
    setCanRelease(open !== null && data.canRelease === true);
    setIsOwner(data.isOwner);
    // The owner sees everything; a platform super admin who is not the owner sees only a pending deletion (and can cancel it).
    setVisible(data.isOwner || open !== null);
  }, [base]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const openDialog = useCallback(async () => {
    setOpen(true);
    setTyped('');
    setError(null);
    setPreview(null);
    setReasons([]);
    setLoadingPreview(true);
    const { data, error: err } = await apiPost<Preview>(`${base}/deletion/preview`);
    setLoadingPreview(false);
    if (err) {
      const list = (err.details as { reasons?: Reason[] } | undefined)?.reasons;
      if (err.status === 409 && list?.length) setReasons(list);
      else setError(err.message);
      return;
    }
    setPreview(data);
  }, [base]);

  const submit = useCallback(async () => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    const { data, error: err } = await apiPost<{ executeAfter: string }>(`${base}/deletion`, {
      confirmToken: preview.confirmToken,
      typedSlug: typed,
    });
    setBusy(false);
    if (err) {
      if (err.code === 'CONFIRM_TOKEN_INVALID') {
        // the single-use token expired or was spent: take a fresh preview, keep the dialog open
        setError(t('errTokenExpired'));
        void openDialog();
        return;
      }
      setError(err.message);
      return;
    }
    // Our own suspension holds it too (Ruling ACCOUNT-CLOSE-2): the same "we received it" wording, no date.
    const heldNow = held || preview.heldByPlatform === true;
    toastSuccess(
      t(heldNow ? 'heldToast' : 'scheduledToast'),
      heldNow
        ? t('heldToastBody')
        : t('scheduledToastBody', {
            date: data?.executeAfter ? storeIsoDay(new Date(data.executeAfter)) : '',
          })
    );
    markClean(); // the typed address is spent: the dialog closes without a prompt
    setOpen(false);
    await loadStatus();
  }, [preview, base, typed, t, toastSuccess, openDialog, loadStatus, markClean, held]);

  const cancel = useCallback(async () => {
    setBusy(true);
    const { error: err } = await apiDelete(`${base}/deletion`);
    setBusy(false);
    if (err) {
      setError(err.message);
      return;
    }
    toastSuccess(t('cancelledToast'), t('cancelledToastBody'));
    await loadStatus();
  }, [base, t, toastSuccess, loadStatus]);

  // Ruling ACCOUNT-CLOSE-2: a super admin lets the deletion of a store we suspended go ahead. Irreversible once it runs.
  const release = useCallback(async () => {
    setBusy(true);
    setError(null);
    const { error: err } = await apiPost(`${base}/deletion/release`);
    setBusy(false);
    if (err) {
      setError(err.message);
      return;
    }
    toastSuccess(t('releasedToast'));
    await loadStatus();
  }, [base, t, toastSuccess, loadStatus]);

  const download = useCallback(async () => {
    setExportMsg(null);
    setBusy(true);
    try {
      // step-up: a single-use token first (the export carries customer details), then the download itself
      const pv = await apiPost<{ confirmToken: string }>(`${base}/export/preview`);
      if (pv.error || !pv.data) return setExportMsg(t('errExportFailed'));
      const res = await apiFetch(`${base}/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmToken: pv.data.confirmToken }),
      });
      if (res.status === 413) return setExportMsg(t('errExportTooLarge'));
      if (res.status === 429) return setExportMsg(t('errExportRateLimited'));
      if (!res.ok) return setExportMsg(t('errExportFailed'));
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download =
        /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ??
        'store-export.zip';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      setExportMsg(t('errExportFailed'));
    } finally {
      setBusy(false);
    }
  }, [base, t]);

  if (!visible) return null;

  return (
    <section className="mt-10 space-y-6" aria-labelledby="owner-lifecycle-title">
      <h2 id="owner-lifecycle-title" className="font-semibold text-foreground">
        {t('title')}
      </h2>
      {isOwner && (
        <div className="rounded-lg border border-border p-6">
          <p className="text-sm font-medium text-foreground">{t('exportTitle')}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t('exportBody')}</p>
          <div className="mt-4">
            <Button variant="outline" onClick={download} disabled={busy} isLoading={busy}>
              {t('exportButton')}
            </Button>
          </div>
          {exportMsg && (
            <p role="alert" className="mt-3 text-sm text-destructive-ink">
              {exportMsg}
            </p>
          )}
        </div>
      )}
      <div className="rounded-lg border-2 border-destructive/40 bg-destructive/5 p-6">
        <p className="text-sm font-medium text-foreground">{t('deleteTitle')}</p>
        {request ? (
          <>
            <p className="mt-1 text-sm text-foreground">
              {held
                ? t('heldPendingBody')
                : t('pendingBody', { date: storeIsoDay(new Date(request.executeAfter)) })}
            </p>
            {request.lastBlock && (
              <p role="status" className="mt-2 text-sm text-destructive-ink">
                {t(reasonKey(request.lastBlock.code))}
              </p>
            )}
            {request.state === 'pending' && (
              <div className="mt-4">
                <Button variant="outline" onClick={cancel} disabled={busy} isLoading={busy}>
                  {t('cancelButton')}
                </Button>
                {canRelease && (
                  <Button variant="outline" onClick={release} disabled={busy} isLoading={busy}>
                    {t('releaseHeld')}
                  </Button>
                )}
              </div>
            )}
            {request.state === 'executing' && (
              <p role="status" className="mt-2 text-sm text-muted-foreground">
                {t('runningBody')}
              </p>
            )}
          </>
        ) : (
          <>
            <p className="mt-1 text-sm text-muted-foreground">
              {t(held ? 'heldDeleteBody' : 'deleteBody')}
            </p>
            <div className="mt-4">
              <Button variant="destructive" onClick={openDialog}>
                {t('deleteButton')}
              </Button>
            </div>
          </>
        )}
        {error && !open && (
          <p role="alert" className="mt-3 text-sm text-destructive-ink">
            {error}
          </p>
        )}
      </div>

      <Modal
        isOpen={open}
        onClose={busy ? () => {} : () => setOpen(false)}
        title={t('dialogTitle')}
      >
        {loadingPreview && <p className="text-sm text-muted-foreground">{t('checking')}</p>}
        {reasons.length > 0 && (
          <div className="space-y-3">
            <p className="text-sm font-medium text-foreground">{t('refusedTitle')}</p>
            {held && <p className="text-sm text-destructive-ink">{t('heldRefusal')}</p>}
            <ul className="list-disc space-y-1 ps-5 text-sm text-destructive-ink">
              {reasons.map(r => (
                <li key={r.code}>
                  {/* cancelled already: "cancel it first" would send them back to a done step, so name the day */}
                  {r.details?.paidUntil
                    ? t('reasonBillingEnds', { date: cairoDay(r.details.paidUntil, locale) })
                    : t(reasonKey(r.code))}
                </li>
              ))}
            </ul>
          </div>
        )}
        {preview && (
          <div className="space-y-4">
            <p className="text-sm text-foreground">
              {held
                ? t('heldConsequence', { name: preview.storeName })
                : t('consequence', {
                    name: preview.storeName,
                    days: String(preview.coolingOffDays),
                  })}
            </p>
            <div>
              <label
                htmlFor="owner-delete-slug"
                className="mb-2 block text-sm font-medium text-foreground"
              >
                {t('typeSlugLabel', { slug: preview.slug })}
              </label>
              <Input
                id="owner-delete-slug"
                value={typed}
                onChange={e => setTyped(e.target.value)}
                disabled={busy}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                dir="ltr"
              />
            </div>
            <Button
              variant="destructive"
              disabled={busy || !slugMatches(typed, preview.slug)}
              isLoading={busy}
              onClick={submit}
            >
              {t(held ? 'heldSubmit' : 'submit')}
            </Button>
          </div>
        )}
        {error && (
          <p role="alert" className="mt-3 text-sm text-destructive-ink">
            {error}
          </p>
        )}
      </Modal>
    </section>
  );
}
