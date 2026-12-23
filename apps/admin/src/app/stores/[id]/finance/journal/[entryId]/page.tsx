'use client';

import { TEXTAREA_CLASSES } from '@/components/ui/tokens';
import { storeTimeZone } from '@/lib/store-time';
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { PageState } from '@/components/PageState';
import { AdminLayout } from '../../../../../../components/AdminLayout';
import { useT } from '@/i18n/useT';
import { apiGet, apiPost } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { useAuth } from '@/lib/auth';
import { intlLocaleForUi, minorToMajor } from '@/lib/format';
import { journalSourceKey, lineMemoForLocale, memoForLocale } from '@/lib/journal-memo';
import { useLocale } from 'next-intl';
import { withNumerals } from '@ebda/shared';

// ─── Types ────────────────────────────────────────────────────────────────────

interface LineAccount {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string | null;
}

interface JournalLine {
  id: string;
  debit: number;
  credit: number;
  lineMemo: string | null;
  lineMemoAr?: string | null;
  account: LineAccount;
}

interface ReversalRef {
  id: string;
  entryNumber: string;
}

interface JournalEntry {
  id: string;
  entryNumber: string;
  postedAt: string;
  source: string;
  memo: string | null;
  memoAr: string | null;
  status: 'posted' | 'reversed' | 'draft';
  /** Entry that reversed this one (this entry is the original). */
  reversedBy: ReversalRef | null;
  /** Entry that this one reverses (this entry is the reversal). */
  reverses: ReversalRef | null;
  lines: JournalLine[];
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function JournalDetailPage() {
  const params = useParams();
  const storeId = params?.id as string;
  const entryId = params?.entryId as string;
  const t = useT('finance.journal');
  const locale = useLocale();

  const [entry, setEntry] = useState<JournalEntry | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const { user } = useAuth();
  const canReverse = user?.role === 'super_admin' || user?.role === 'store_admin';
  const [reversing, setReversing] = useState(false);
  const [reason, setReason] = useState('');
  const [reverseError, setReverseError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function reverse() {
    setBusy(true);
    setReverseError(null);
    const { error: apiError } = await apiPost(
      `/api/v1/stores/${storeId}/finance/journal/${entryId}/reverse`,
      { reason }
    ).catch(() => ({ error: { message: t('reverseFailed') } }));
    setBusy(false);
    if (apiError) {
      setReverseError(apiError.message || t('reverseFailed'));
      return;
    }
    setReversing(false);
    setReason('');
    setRetryKey(k => k + 1);
  }

  useEffect(() => {
    if (!storeId || !entryId) return;
    apiGet<JournalEntry>(`/api/v1/stores/${storeId}/finance/journal/${entryId}`)
      .then(({ data, error: apiError }) => {
        if (apiError) {
          setError(apiError.message);
        } else if (data) {
          setEntry(data);
        } else {
          setError(t('entryNotFound'));
        }
      })
      .catch(() => setError(t('loadEntryFailed')));
  }, [storeId, entryId, retryKey]);

  const backHref = `/stores/${storeId}/finance/journal`;

  if (error || !entry) {
    return (
      <AdminLayout title={t('title')} parent={{ label: t('title'), href: backHref }}>
        <PageState loading={!error} error={error} onRetry={() => setRetryKey(k => k + 1)}>
          {null}
        </PageState>
      </AdminLayout>
    );
  }

  const totalDr = entry.lines.reduce((s, l) => s + l.debit, 0);
  const totalCr = entry.lines.reduce((s, l) => s + l.credit, 0);
  const sourceKey = journalSourceKey(entry.source);
  const sourceLabel = sourceKey ? t(sourceKey) : entry.source.replace(/_/g, ' ');

  return (
    <AdminLayout
      parent={{ label: t('title'), href: backHref }}
      title={entry.entryNumber}
      subtitle={`${new Date(entry.postedAt).toLocaleString(intlLocaleForUi(), withNumerals({ timeZone: storeTimeZone() }))} · ${sourceLabel}`}
    >
      <div className="page-reading space-y-5">
        {/* Entry header card */}
        <div className="rounded-md border border-border bg-card p-5 space-y-2">
          {memoForLocale(entry, locale, t) && (
            <p className="text-sm text-foreground">{memoForLocale(entry, locale, t)}</p>
          )}

          {/* Reversal notices */}
          {entry.status === 'reversed' && entry.reversedBy && (
            <p className="text-sm text-warning-ink">
              {t('reversed')}{' '}
              <Link
                href={`/stores/${storeId}/finance/journal/${entry.reversedBy.id}`}
                className="underline underline-offset-2"
              >
                {entry.reversedBy.entryNumber}
              </Link>
            </p>
          )}
          {entry.reverses && (
            <p className="text-sm text-warning-ink">
              {t('reverses')}{' '}
              <Link
                href={`/stores/${storeId}/finance/journal/${entry.reverses.id}`}
                className="underline underline-offset-2"
              >
                {entry.reverses.entryNumber}
              </Link>
            </p>
          )}
        </div>

        {canReverse && entry.source === 'manual' && entry.status === 'posted' && (
          <div className="rounded-lg border border-border bg-card p-5 space-y-3">
            {!reversing ? (
              <Button variant="secondary" onClick={() => setReversing(true)}>
                {t('reverseButton')}
              </Button>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">{t('reverseHelp')}</p>
                <label className="block space-y-1">
                  <span className="text-sm font-medium">{t('reverseReasonLabel')}</span>
                  <textarea
                    value={reason}
                    onChange={e => setReason(e.target.value)}
                    maxLength={500}
                    rows={2}
                    className={TEXTAREA_CLASSES}
                  />
                </label>
                {reverseError && <p className="text-sm text-destructive-ink">{reverseError}</p>}
                <div className="flex gap-2">
                  <Button
                    onClick={() => void reverse()}
                    disabled={busy || reason.trim().length < 3}
                  >
                    {t('reverseConfirm')}
                  </Button>
                  <Button variant="secondary" onClick={() => setReversing(false)} disabled={busy}>
                    {t('reverseCancel')}
                  </Button>
                </div>
              </>
            )}
          </div>
        )}

        {/* Lines table — genuine accounting ledger (debit/credit columns are
            the point); kept as an isolated horizontal-scroll container per
            the B1 mobile-table exception rather than card-stacked. */}
        <div className="rounded-md border border-border overflow-x-auto">
          <table className="w-full min-w-[520px] text-sm">
            <thead className="bg-muted/30">
              <tr>
                <th className="text-start px-3 py-2 font-medium text-muted-foreground w-24">
                  {t('account')}
                </th>
                <th className="text-start px-3 py-2 font-medium text-muted-foreground">
                  {t('memo')}
                </th>
                <th className="text-end px-3 py-2 font-medium text-muted-foreground w-32">
                  {t('debit')}
                </th>
                <th className="text-end px-3 py-2 font-medium text-muted-foreground w-32">
                  {t('credit')}
                </th>
              </tr>
            </thead>
            <tbody>
              {entry.lines.map(line => (
                <tr key={line.id} className="border-t border-border/40">
                  <td className="px-3 py-2 font-mono text-sm text-muted-foreground">
                    {line.account.code}
                  </td>
                  <td className="px-3 py-2">
                    <span className="text-foreground">
                      {/* a line with no text of its own is named by its account, in the screen's language */}
                      {lineMemoForLocale(line, locale, t, entry.source) ??
                        ((locale === 'ar' && line.account.nameAr) || line.account.nameEn)}
                    </span>
                    {locale !== 'ar' && line.account.nameAr && !line.lineMemo && (
                      <span className="text-muted-foreground text-xs ms-2" dir="rtl">
                        — {line.account.nameAr}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-end font-mono text-sm">
                    {line.debit > 0 ? minorToMajor(line.debit) : ''}
                  </td>
                  <td className="px-3 py-2 text-end font-mono text-sm">
                    {line.credit > 0 ? minorToMajor(line.credit) : ''}
                  </td>
                </tr>
              ))}
            </tbody>
            {/* Totals footer */}
            <tfoot className="bg-muted/20 border-t border-border">
              <tr>
                <td className="px-3 py-2 text-sm font-medium text-muted-foreground" colSpan={2}>
                  {t('totalLabel')}
                </td>
                <td className="px-3 py-2 text-end font-mono text-sm font-semibold">
                  {minorToMajor(totalDr)}
                </td>
                <td className="px-3 py-2 text-end font-mono text-sm font-semibold">
                  {minorToMajor(totalCr)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </AdminLayout>
  );
}
