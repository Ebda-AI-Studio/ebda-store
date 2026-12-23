'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { useLocale } from 'next-intl';
import { isMoneyField, moneyText } from './format';
import { Modal, useToast } from '@ebda/ui';
import { formatDateTime } from '@/lib/format';
import { Button } from '@/components/ui/Button';
import { FIELD_CLASSES } from '@/components/ui/tokens';
import { AdminLayout } from '../../../../components/AdminLayout';
import { LoadedList } from '../../../../components/LoadedList';
import { useRequireFeature } from '../../../../hooks/useRequireFeature';
import { apiGet, apiPost, apiPut } from '../../../../lib/api';
import { useT } from '@/i18n/useT';

/**
 * What the merchant's own assistant (a Merchant MCP key) did, and what it is waiting to do (Ruling AGENT-MERCHANT-RULE-1).
 *
 *  - Waiting: a large or irreversible change the assistant asked for. The values shown are read from the store NOW by the server, never
 *    the assistant's own words. Approve sends back the hash of what was shown; if the store changed since, nothing is applied and the
 *    fresh values replace the card.
 *  - Recent changes: everyday changes that ran at once, with who (which key) and an undo for 24 hours. Undo says what it cannot restore
 *    and is refused if the same field was edited since.
 *  - Limits: the merchant's own thresholds (the server clamps them to safe bounds).
 */

type Field = { before: unknown; after: unknown };
interface PendingRow {
  id: string;
  tool: string;
  label: string;
  keyName?: string;
  createdAt: number;
  expiresAt: number;
  reasons: string[];
  fields: Record<string, Field>;
  viewHash: string | null;
  state: 'ready' | 'target_missing';
}
interface ChangeRow {
  id: string;
  tool: string;
  label: string;
  keyName?: string;
  at: number;
  fields: Record<string, Field>;
  undoable: boolean;
  undoUntil: number | null;
  undoneAt: number | null;
  approvedBy?: string;
}
interface DecidedRow {
  id: string;
  tool: string;
  label: string;
  status: string;
  at: number;
  keyName?: string;
}
interface Limits {
  priceDropPercent: number;
  couponPercent: number;
  couponFixedMinor: number;
  windowHours: number;
  productsPerHour: number;
}
interface Activity {
  pending: PendingRow[];
  changes: ChangeRow[];
  decided: DecidedRow[];
  settings: Limits;
  defaults: Limits;
  bounds: Record<keyof Limits, [number, number]>;
  currency: string;
}

const LIMIT_KEYS: Array<keyof Limits> = [
  'priceDropPercent',
  'couponPercent',
  'couponFixedMinor',
  'windowHours',
  'productsPerHour',
];

export default function AgentActivityPage() {
  const { gate } = useRequireFeature('merchant_mcp');
  const params = useParams();
  const storeId = params?.id as string;
  const t = useT('agentActivity');
  const { success: toastSuccess, error: toastError } = useToast();
  const base = `/api/v1/stores/${storeId}/integrations/agent-activity`;

  const [data, setData] = useState<Activity | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [limits, setLimits] = useState<Limits | null>(null);
  const [undoTarget, setUndoTarget] = useState<ChangeRow | null>(null);
  // A card the server refreshed after the store changed under it.
  const [refreshed, setRefreshed] = useState<Record<string, true>>({});

  const load = useCallback(async () => {
    if (!storeId) return;
    const { data: res, error } = await apiGet<Activity>(base);
    setLoadError(error ? error.message : null);
    if (res) {
      setData(res);
      setLimits(res.settings);
    }
  }, [storeId, base]);

  useEffect(() => {
    void load();
  }, [load]);

  const locale = useLocale() === 'ar' ? 'ar' : 'en';
  const money = (minor: unknown) => moneyText(minor, data?.currency, locale);
  const when = (ms: number) => formatDateTime(new Date(ms).toISOString());
  const show = (key: string, v: unknown, fields: Record<string, Field>): string => {
    if (v === null || v === undefined || v === '') return t('value.none');
    if (typeof v === 'boolean') return v ? t('value.yes') : t('value.no');
    if (isMoneyField(key, fields)) return money(v) || String(v);
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return when(Date.parse(v));
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  };
  const fieldLabel = (key: string) => (t.has(`fields.${key}`) ? t(`fields.${key}`) : key);
  const toolLabel = (tool: string) => (t.has(`tools.${tool}`) ? t(`tools.${tool}`) : tool);
  const reasonLabel = (r: string) => (t.has(`reasons.${r}`) ? t(`reasons.${r}`) : r);

  const approve = async (row: PendingRow) => {
    if (!row.viewHash) return;
    setBusy(row.id);
    const { error } = await apiPost(`${base}/requests/${row.id}/approve`, {
      viewHash: row.viewHash,
    });
    setBusy(null);
    if (error?.code === 'CHANGED_SINCE_REQUEST') {
      const view = (error.details as { view?: PendingRow } | undefined)?.view;
      if (view)
        setData(d =>
          d ? { ...d, pending: d.pending.map(p => (p.id === row.id ? { ...p, ...view } : p)) } : d
        );
      setRefreshed(r => ({ ...r, [row.id]: true }));
      toastError(t('toast.changedTitle'), t('toast.changedBody'));
      return;
    }
    if (error) {
      toastError(t('toast.approveFailed'), error.message);
      await load();
      return;
    }
    toastSuccess(t('toast.approved'));
    await load();
  };

  const reject = async (row: PendingRow) => {
    setBusy(row.id);
    const { error } = await apiPost(`${base}/requests/${row.id}/reject`);
    setBusy(null);
    if (error) toastError(t('toast.rejectFailed'), error.message);
    else toastSuccess(t('toast.rejected'));
    await load();
  };

  const undo = async (row: ChangeRow) => {
    setBusy(row.id);
    const { error } = await apiPost(`${base}/changes/${row.id}/undo`);
    setBusy(null);
    setUndoTarget(null);
    if (error?.code === 'CHANGED_SINCE_CHANGE') {
      const fields = ((error.details as { fields?: string[] } | undefined)?.fields ?? [])
        .map(fieldLabel)
        .join(', ');
      toastError(t('toast.undoRefusedTitle'), t('toast.undoRefusedBody', { fields }));
      return;
    }
    if (error) {
      toastError(t('toast.undoFailed'), error.message);
      return;
    }
    toastSuccess(t('toast.undone'));
    await load();
  };

  const saveLimits = async () => {
    if (!limits) return;
    setBusy('limits');
    const { data: res, error } = await apiPut<{ settings: Limits }>(`${base}/settings`, limits);
    setBusy(null);
    if (error) {
      toastError(t('toast.saveFailed'), error.message);
      return;
    }
    if (res) setLimits(res.settings);
    toastSuccess(t('toast.saved'));
    await load();
  };

  if (gate) return gate;

  const rowsOf = (fields: Record<string, Field>) => Object.entries(fields);

  return (
    <AdminLayout title={t('page.title')} subtitle={t('page.subtitle')}>
      <div className="space-y-6">
        <LoadedList error={loadError} onRetry={() => void load()} hasRows={data !== null}>
          <section aria-labelledby="aa-pending" className="space-y-3">
            <h2 id="aa-pending" className="text-sm font-semibold text-foreground">
              {t('pending.title')}
            </h2>
            {data && data.pending.length === 0 ? (
              <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
                {t('pending.empty')}
              </p>
            ) : null}
            {data?.pending.map(row => (
              <article key={row.id} className="rounded-lg border border-warning/40 bg-card p-4">
                <header className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="text-sm font-semibold text-foreground" dir="auto">
                    {toolLabel(row.tool)} · {row.label}
                  </h3>
                  <span className="text-sm text-muted-foreground">
                    {t('pending.from', { key: row.keyName ?? '—' })} ·{' '}
                    {t('pending.until', { time: when(row.expiresAt) })}
                  </span>
                </header>
                <p className="mt-2 text-sm text-muted-foreground">
                  {t('pending.why', { reasons: row.reasons.map(reasonLabel).join(' · ') })}
                </p>
                {refreshed[row.id] ? (
                  <p
                    role="status"
                    className="mt-2 rounded-md bg-warning/10 p-2 text-sm text-foreground"
                  >
                    {t('pending.refreshed')}
                  </p>
                ) : null}
                {row.state === 'target_missing' ? (
                  <p className="mt-3 text-sm text-destructive-ink">{t('pending.missing')}</p>
                ) : (
                  <dl className="mt-3 grid gap-2 text-sm">
                    {rowsOf(row.fields).map(([k, f]) => (
                      <div key={k} className="grid grid-cols-[8rem_1fr] gap-2" dir="auto">
                        <dt className="text-muted-foreground">{fieldLabel(k)}</dt>
                        <dd className="flex flex-wrap items-center gap-2">
                          <span className="text-muted-foreground line-through">
                            {show(k, f.before, row.fields)}
                          </span>
                          <span aria-hidden>→</span>
                          <span className="font-medium text-foreground">
                            {show(k, f.after, row.fields)}
                          </span>
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
                <p className="mt-3 text-sm text-muted-foreground">{t('pending.valuesNote')}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="lg"
                    disabled={busy !== null || row.state !== 'ready'}
                    onClick={() => void approve(row)}
                  >
                    {t('pending.approve')}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="lg"
                    disabled={busy !== null}
                    onClick={() => void reject(row)}
                  >
                    {t('pending.reject')}
                  </Button>
                </div>
              </article>
            ))}
          </section>

          <section aria-labelledby="aa-changes" className="space-y-3">
            <h2 id="aa-changes" className="text-sm font-semibold text-foreground">
              {t('changes.title')}
            </h2>
            <p className="text-sm text-muted-foreground">{t('changes.undoLimit')}</p>
            {data && data.changes.length === 0 ? (
              <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
                {t('changes.empty')}
              </p>
            ) : null}
            {data?.changes.map(row => (
              <article key={row.id} className="rounded-lg border bg-card p-4">
                <header className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="text-sm font-semibold text-foreground" dir="auto">
                    {toolLabel(row.tool)} · {row.label}
                  </h3>
                  <span className="text-sm text-muted-foreground">
                    {when(row.at)} · {t('changes.by', { key: row.keyName ?? '—' })}
                    {row.approvedBy ? ` · ${t('changes.approvedByYou')}` : ''}
                  </span>
                </header>
                <dl className="mt-2 grid gap-1 text-sm">
                  {rowsOf(row.fields).map(([k, f]) => (
                    <div key={k} className="grid grid-cols-[8rem_1fr] gap-2" dir="auto">
                      <dt className="text-muted-foreground">{fieldLabel(k)}</dt>
                      <dd className="flex flex-wrap items-center gap-2">
                        <span className="text-muted-foreground line-through">
                          {show(k, f.before, row.fields)}
                        </span>
                        <span aria-hidden>→</span>
                        <span className="text-foreground">{show(k, f.after, row.fields)}</span>
                      </dd>
                    </div>
                  ))}
                </dl>
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  {row.undoneAt ? (
                    <span className="text-sm text-muted-foreground">
                      {t('changes.undoneAt', { time: when(row.undoneAt) })}
                    </span>
                  ) : row.undoable ? (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={busy !== null}
                        onClick={() => setUndoTarget(row)}
                      >
                        {t('changes.undo')}
                      </Button>
                      {row.undoUntil ? (
                        <span className="text-sm text-muted-foreground">
                          {t('changes.undoUntil', { time: when(row.undoUntil) })}
                        </span>
                      ) : null}
                    </>
                  ) : (
                    <span className="text-sm text-muted-foreground">
                      {t.has(`changes.undoNotes.${row.tool}`)
                        ? t(`changes.undoNotes.${row.tool}`)
                        : t('changes.noUndo')}
                    </span>
                  )}
                </div>
              </article>
            ))}
          </section>

          {data && data.decided.length > 0 ? (
            <section aria-labelledby="aa-decided" className="space-y-2">
              <h2 id="aa-decided" className="text-sm font-semibold text-foreground">
                {t('decided.title')}
              </h2>
              <ul className="divide-y rounded-lg border bg-card text-sm">
                {data.decided.map(d => (
                  <li
                    key={d.id}
                    className="flex flex-wrap items-center justify-between gap-2 p-3"
                    dir="auto"
                  >
                    <span>
                      {toolLabel(d.tool)} · {d.label}
                    </span>
                    <span className="text-sm text-muted-foreground">
                      {t(`decided.status.${d.status}`)} · {when(d.at)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {limits && data ? (
            <section
              aria-labelledby="aa-limits"
              className="space-y-3 rounded-lg border bg-card p-4"
            >
              <h2 id="aa-limits" className="text-sm font-semibold text-foreground">
                {t('limits.title')}
              </h2>
              <p className="text-sm leading-relaxed text-muted-foreground">{t('limits.body')}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                {LIMIT_KEYS.map(k => (
                  <label key={k} className="grid gap-1 text-sm">
                    <span className="text-foreground">{t(`limits.${k}`)}</span>
                    <input
                      type="number"
                      inputMode="numeric"
                      className={`${FIELD_CLASSES} min-h-11`}
                      min={data.bounds[k][0]}
                      max={data.bounds[k][1]}
                      value={limits[k]}
                      onChange={e => setLimits({ ...limits, [k]: Number(e.target.value) })}
                    />
                    <span className="text-sm text-muted-foreground">
                      {t('limits.range', {
                        min: data.bounds[k][0],
                        max: data.bounds[k][1],
                        def: data.defaults[k],
                      })}
                    </span>
                  </label>
                ))}
              </div>
              <Button type="button" disabled={busy !== null} onClick={() => void saveLimits()}>
                {t('limits.save')}
              </Button>
            </section>
          ) : null}
        </LoadedList>
      </div>

      <Modal
        isOpen={undoTarget !== null}
        onClose={() => setUndoTarget(null)}
        title={t('undoDialog.title', { what: undoTarget?.label ?? '' })}
      >
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground" dir="auto">
            {t('undoDialog.body')}
          </p>
          <p className="text-sm text-muted-foreground" dir="auto">
            {t('undoDialog.cannot')}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setUndoTarget(null)}>
              {t('undoDialog.cancel')}
            </Button>
            <Button
              type="button"
              disabled={busy !== null}
              onClick={() => undoTarget && void undo(undoTarget)}
            >
              {t('undoDialog.confirm')}
            </Button>
          </div>
        </div>
      </Modal>
    </AdminLayout>
  );
}
