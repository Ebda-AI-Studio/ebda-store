'use client';

import { useCallback, useEffect, useState } from 'react';
import { useToast } from '@ebda/ui';
import { minorToDecimalString } from '@ebda/shared';
import { PortalModal } from './PortalModal';
import { FIELD_CLASSES } from '@/components/ui/tokens';
import { Button } from '@/components/ui/Button';
import { ErrorState } from '@/components/ErrorState';
import { currencyLabel } from '@/lib/format';
import { apiGet, apiRequest } from '../../../../../../lib/api';
import { useT } from '@/i18n/useT';
import { useInlineFormGuard } from '@/hooks/useInlineFormGuard';

interface Line {
  lineId: string;
  name: string;
  quantity: number;
  owed: number;
  paidBack: number | null;
  method: string | null;
  reference: string | null;
  unbooked: boolean;
}

/**
 * REFUND-FIXES-1222 (2): cancelled lines of a paid order that the merchant still has to pay back by hand. "I paid this back" records
 * it once per line, and only then is it a refund in the books. Nothing shows for an order without such a line.
 */
export function BackorderPaybackCard({
  storeId,
  orderId,
  currency,
  canRefund,
  onRecorded,
  refreshKey,
}: {
  storeId: string;
  orderId: string;
  currency: string;
  canRefund: boolean;
  onRecorded?: () => void;
  /** re-read when the order changed (its status or payment figures) */
  refreshKey?: string;
}) {
  const t = useT('orders.detail.paidBack');
  const tCommon = useT('common');
  const toast = useToast();
  const [lines, setLines] = useState<Line[]>([]);
  const [closed, setClosed] = useState(false);
  const [open, setOpen] = useState<Line | null>(null);
  const [busy, setBusy] = useState(false);
  const [method, setMethod] = useState<'cash' | 'bank_transfer'>('cash');
  const [reference, setReference] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  // A failed read is not "nothing owed": the card stays, says so, and takes no payback until a read works.
  const [loadError, setLoadError] = useState<string | null>(null);

  useInlineFormGuard(open !== null, { method, reference }, open?.lineId ?? null);

  const load = useCallback(async () => {
    const { data, error } = await apiGet<{ lines: Line[]; closed: boolean }>(
      `/api/v1/stores/${storeId}/orders/${orderId}/backorder-paybacks`
    );
    if (error || !data) {
      setLoadError(error?.message ?? '');
      setOpen(null);
      return;
    }
    setLoadError(null);
    setLines(data.lines);
    setClosed(data.closed === true);
  }, [storeId, orderId]);

  // another order's lines are never shown on this one
  useEffect(() => {
    setLines([]);
    setClosed(false);
    setLoadError(null);
    setOpen(null);
  }, [storeId, orderId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  if (!lines.length && loadError === null) return null;

  const send = async (line: Line, amount: number, how: string, note: string) => {
    setBusy(true);
    setFailure(null);
    const { data, error } = await apiRequest(
      `/api/v1/stores/${storeId}/orders/${orderId}/backorder-paybacks/${line.lineId}`,
      {
        method: 'POST',
        body: JSON.stringify({ amount, method: how, reference: note.trim() || undefined }),
      }
    );
    setBusy(false);
    if (error || !data) {
      setFailure(error?.message ?? t('failed'));
    } else {
      toast.success(t('done'));
      setOpen(null);
      onRecorded?.();
    }
    await load();
  };

  // what the line owes as last read: the server takes that figure and no other
  const owed = open ? (lines.find(l => l.lineId === open.lineId)?.owed ?? 0) : 0;
  const money = (minor: number) => `${minorToDecimalString(minor)} ${currencyLabel(currency)}`;
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <h3 className="text-sm font-semibold text-foreground">{t('title')}</h3>
      {closed && <p className="mt-1 text-sm text-muted-foreground">{t('closed')}</p>}
      {loadError !== null && <ErrorState compact message={loadError} onRetry={() => void load()} />}
      <ul className="mt-2 space-y-3">
        {lines.map(line => (
          <li key={line.lineId} className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 text-sm">
              <p className="text-foreground">
                <bdi>{line.name}</bdi> × {line.quantity}
              </p>
              <p className="text-muted-foreground">
                {line.paidBack !== null
                  ? t(line.method === 'bank_transfer' ? 'paidBank' : 'paidCash', {
                      amount: money(line.paidBack),
                    })
                  : line.owed > 0
                    ? t('owed', { amount: money(line.owed) })
                    : closed
                      ? null
                      : t('alreadyBack')}
                {line.reference ? (
                  <>
                    {' · '}
                    <bdi>{line.reference}</bdi>
                  </>
                ) : null}
              </p>
            </div>
            {canRefund && line.paidBack === null && line.owed > 0 && (
              <Button
                type="button"
                variant="outline"
                disabled={loadError !== null}
                onClick={() => {
                  setMethod('cash');
                  setReference('');
                  setFailure(null);
                  setOpen(line);
                }}
              >
                {t('button')}
              </Button>
            )}
            {canRefund && line.paidBack !== null && line.unbooked && (
              <Button
                type="button"
                variant="outline"
                disabled={busy || loadError !== null}
                onClick={() =>
                  void send(line, line.paidBack!, line.method ?? 'cash', line.reference ?? '')
                }
              >
                {t('finish')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {failure && !open && (
        <p role="alert" className="mt-2 text-sm text-destructive-ink">
          {failure}
        </p>
      )}

      <PortalModal
        isOpen={open !== null}
        onClose={() => !busy && setOpen(null)}
        title={t('button')}
        size="sm"
      >
        {open && (
          <>
            <p className="text-sm text-muted-foreground">{t('body')}</p>
            <p className="mt-4 text-base font-semibold text-foreground">
              {t('owed', { amount: money(owed) })}
            </p>
            <label className="mt-4 block text-sm font-medium text-foreground">
              {t('method')}
              <select
                value={method}
                onChange={e => setMethod(e.target.value as 'cash' | 'bank_transfer')}
                disabled={busy}
                className={`mt-1 ${FIELD_CLASSES}`}
              >
                <option value="cash">{t('cash')}</option>
                <option value="bank_transfer">{t('bank')}</option>
              </select>
            </label>
            <label className="mt-4 block text-sm font-medium text-foreground">
              {t('reference')}
              <input
                type="text"
                value={reference}
                maxLength={100}
                onChange={e => setReference(e.target.value)}
                disabled={busy}
                className={`mt-1 ${FIELD_CLASSES}`}
              />
            </label>
            {failure && (
              <p role="alert" className="mt-3 text-sm text-destructive-ink">
                {failure}
              </p>
            )}
            <div className="mt-6 flex justify-end gap-3">
              <Button variant="outline" onClick={() => setOpen(null)} disabled={busy}>
                {tCommon('cancel')}
              </Button>
              <Button
                onClick={() => void send(open, owed, method, reference)}
                disabled={busy || owed < 1}
                isLoading={busy}
              >
                {t('confirm')}
              </Button>
            </div>
          </>
        )}
      </PortalModal>
    </section>
  );
}
