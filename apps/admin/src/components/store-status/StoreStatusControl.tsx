'use client';

import { useId, useState } from 'react';
import Link from 'next/link';
import { Modal, useToast } from '@ebda/ui';
import { Button } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { apiPatch } from '@/lib/api';
import { invalidateSuspension } from '@/lib/suspension-read';
import { TEXTAREA_CLASSES } from '@/components/ui/tokens';
import { useInlineFormGuard } from '@/hooks/useInlineFormGuard';

/** The API's cap on a suspension reason (the status route's body schema, store.routes.ts). */
const SUSPEND_REASON_MAX = 500;

type Action = 'suspend' | 'reinstate' | 'activate';

interface StoreStatusControlProps {
  storeId: string;
  storeName: string;
  /** `active`, `inactive` or `suspended`. */
  status: string;
  /** Called after the API confirmed the change, so the page re-reads the store. */
  onChanged: () => void | Promise<void>;
}

/**
 * Suspend / Reinstate / Activate a store: the ONE super-admin writer of a store's status (QA-81). The dashboard,
 * Settings and Features danger zones all render this, so none of them can suspend without a reason or a confirmation.
 *
 * - active: Suspend. inactive (closed by its owner): Suspend, or Activate. suspended: Reinstate.
 * - Suspend needs a reason: the merchant reads it in the banner, and it is what their appeal answers.
 * - Reinstating a store that was closed before the suspension gives back a closed store (the API answers `inactive`).
 * - A refusal is shown inside the dialog, with a link to the delivery price when that is what blocks opening.
 * All go to `PATCH /api/v1/stores/:id/status` (super_admin + MFA on the server; hiding this for other roles is the
 * caller's job).
 */
export function StoreStatusControl({
  storeId,
  storeName,
  status,
  onChanged,
}: StoreStatusControlProps) {
  const t = useT('storeStatus');
  const { success: toastSuccess } = useToast();
  const reasonId = useId();
  const [open, setOpen] = useState<Action | null>(null);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);

  const suspended = status === 'suspended';
  const closed = status === 'inactive';
  const trimmed = reason.trim();
  const reasonInvalid = open === 'suspend' && trimmed.length === 0;
  // A half-typed suspension reason is protected from a stray link click or Back.
  const guard = useInlineFormGuard(open === 'suspend', reason, open);

  const close = () => {
    if (busy) return;
    setOpen(null);
    setReason('');
    setTouched(false);
    setError(null);
  };

  const submit = async () => {
    if (!open) return;
    if (open === 'suspend' && trimmed.length === 0) {
      setTouched(true);
      return;
    }
    setBusy(true);
    setError(null);
    let result: Awaited<ReturnType<typeof apiPatch<{ status: string }>>>;
    try {
      result = await apiPatch<{ status: string }>(
        `/api/v1/stores/${storeId}/status`,
        open === 'suspend' ? { status: 'suspended', reason: trimmed } : { status: 'active' }
      );
    } catch {
      // a thrown request (network, a failed token refresh) must not leave the dialog stuck busy
      setError({ message: t('failed') });
      return;
    } finally {
      setBusy(false);
    }
    const { data, error: apiErr } = result;
    if (apiErr) {
      setError({ code: apiErr.code, message: apiErr.message || t('failed') });
      return;
    }
    invalidateSuspension(storeId);
    guard.markClean();
    if (open === 'suspend') {
      toastSuccess(t('suspendedToast'), t('suspendedToastBody', { name: storeName }));
    } else if (open === 'activate') {
      toastSuccess(t('activatedToast'), t('activatedToastBody', { name: storeName }));
    } else if (data?.status === 'inactive') {
      // suspended while closed: lifting it gives back a closed store, which its owner publishes
      toastSuccess(t('liftedClosedToast'), t('liftedClosedToastBody', { name: storeName }));
    } else {
      toastSuccess(t('reinstatedToast'), t('reinstatedToastBody', { name: storeName }));
    }
    setOpen(null);
    setReason('');
    setTouched(false);
    await onChanged();
  };

  const title = (a: Action) =>
    a === 'suspend'
      ? t('suspendTitle')
      : a === 'activate'
        ? t('activateTitle')
        : t('reinstateTitle');

  return (
    <>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex-1">
          <p className="text-sm font-medium text-foreground">
            {suspended ? t('reinstateTitle') : t('suspendTitle')}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            {suspended ? t('reinstateDescription') : t('suspendDescription')}
          </p>
          {closed && <p className="mt-1 text-sm text-muted-foreground">{t('closedNote')}</p>}
          {suspended && (
            <p className="mt-1 text-sm">
              <Link href="/trust-requests" className="text-primary-ink underline">
                {t('appealsLink')}
              </Link>
            </p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {closed && (
            <Button variant="outline" onClick={() => setOpen('activate')}>
              {t('activateTitle')}
            </Button>
          )}
          <Button
            variant={suspended ? 'default' : 'destructive'}
            onClick={() => setOpen(suspended ? 'reinstate' : 'suspend')}
          >
            {suspended ? t('reinstateTitle') : t('suspendTitle')}
          </Button>
        </div>
      </div>

      <Modal isOpen={open !== null} onClose={close} title={open ? title(open) : ''} size="sm">
        {open === 'suspend' ? (
          <>
            <p className="text-sm text-muted-foreground">{t('suspendBody', { name: storeName })}</p>
            <label htmlFor={reasonId} className="mt-4 block text-sm font-medium text-foreground">
              {t('reasonLabel')}
            </label>
            <textarea
              id={reasonId}
              value={reason}
              onChange={e => setReason(e.target.value)}
              onBlur={() => setTouched(true)}
              maxLength={SUSPEND_REASON_MAX}
              rows={4}
              required
              aria-required="true"
              aria-invalid={touched && reasonInvalid}
              aria-describedby={`${reasonId}-hint`}
              disabled={busy}
              className={`mt-1 ${TEXTAREA_CLASSES}`}
            />
            <p
              id={`${reasonId}-hint`}
              className={`mt-1 text-sm ${touched && reasonInvalid ? 'text-destructive-ink' : 'text-muted-foreground'}`}
            >
              {touched && reasonInvalid ? t('reasonRequired') : t('reasonHint')}
            </p>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            {open === 'activate'
              ? t('activateBody', { name: storeName })
              : t('reinstateBody', { name: storeName })}
          </p>
        )}
        {error && (
          <div role="alert" className="mt-3 text-sm text-destructive-ink">
            <p>{error.message}</p>
            {error.code === 'DELIVERY_PRICE_REQUIRED' && (
              <Link
                href={`/stores/${storeId}/shipping`}
                className="inline-flex min-h-11 items-center font-medium underline"
              >
                {t('openDelivery')}
              </Link>
            )}
          </div>
        )}
        <div className="mt-6 flex justify-end gap-3">
          <Button variant="outline" onClick={close} disabled={busy}>
            {t('cancel')}
          </Button>
          <Button
            variant={open === 'suspend' ? 'destructive' : 'default'}
            onClick={submit}
            disabled={busy || (open === 'suspend' && touched && reasonInvalid)}
            isLoading={busy}
          >
            {open === 'suspend'
              ? t('suspendConfirm')
              : open === 'activate'
                ? t('activateConfirm')
                : t('reinstateConfirm')}
          </Button>
        </div>
      </Modal>
    </>
  );
}
