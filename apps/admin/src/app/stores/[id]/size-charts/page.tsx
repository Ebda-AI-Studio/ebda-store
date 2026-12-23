'use client';

/**
 * /stores/[id]/size-charts — the store's size charts (B0 Task 9).
 *
 * "Every data has a UI" for `size_charts`: the list (name, shape, unit, how many products and
 * categories use it) plus the grid editor. Products pick a chart in FulfilmentCard, categories in
 * the category form; the storefront shows it in the PDP size-guide dialog and on /size-guide.
 */

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { useLocale } from 'next-intl';
import { sizeChartName, sizeChartSchema } from '@ebda/shared';
import { useT } from '@/i18n/useT';
import { useConfirm } from '@/hooks/useConfirm';
import { useInlineFormGuard } from '@/hooks/useInlineFormGuard';
import { AdminLayout } from '../../../../components/AdminLayout';
import { apiDelete, apiGet, apiPost, apiPut } from '../../../../lib/api';
import {
  EMPTY_SIZE_CHART,
  SizeChartEditor,
  type SizeChartDraft,
} from './_components/SizeChartEditor';
import { SizeChartLinks } from './_components/SizeChartLinks';
import { LoadedList } from '@/components/LoadedList';
import { Button } from '@/components/ui/Button';

interface StoredSizeChart extends SizeChartDraft {
  id: string;
  _count?: { products: number; categories: number };
}

export default function SizeChartsPage() {
  const params = useParams();
  const storeId = params.id as string;
  const t = useT('sizeCharts.page');
  const askConfirm = useConfirm();
  const tEditor = useT('sizeCharts.editor');
  const locale = useLocale();
  const lang = locale === 'en' ? 'en' : 'ar';

  const [charts, setCharts] = useState<StoredSizeChart[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // A failed load is not "no charts yet"; `error` above is for a failed delete.
  const [loadError, setLoadError] = useState<string | null>(null);
  // null = list only; 'new' = creating; otherwise the id being edited.
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<SizeChartDraft>(EMPTY_SIZE_CHART);
  // The chart whose "link to products and categories" panel is open.
  const [linking, setLinking] = useState<string | null>(null);
  // A chart's link writes are running (paced: over a minute for many rows): its panel stays open, leaving warns, and no
  // other chart starts a loop of its own.
  const [writing, setWriting] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // The inline editor holds typed rows: guard navigation / tab close while it differs from what opened.
  useInlineFormGuard(editing !== null, draft, editing, writing !== null);

  const fetchCharts = useCallback(async () => {
    const { data, error: apiError } = await apiGet<{ sizeCharts: StoredSizeChart[] }>(
      `/api/v1/stores/${storeId}/size-charts`
    );
    if (apiError) setLoadError(t('loadFailed'));
    else {
      setCharts(data?.sizeCharts ?? []);
      setError(null);
      setLoadError(null);
    }
    setLoading(false);
  }, [storeId, t]);

  useEffect(() => {
    void fetchCharts();
  }, [fetchCharts]);

  const openNew = () => {
    setDraft(structuredClone(EMPTY_SIZE_CHART));
    setSaveError(null);
    setEditing('new');
  };

  const openEdit = (c: StoredSizeChart) => {
    setDraft({
      name: c.name,
      nameAr: c.nameAr,
      unit: c.unit,
      columns: c.columns,
      rows: c.rows,
      note: c.note,
      noteAr: c.noteAr,
    });
    setSaveError(null);
    setEditing(c.id);
  };

  const save = async () => {
    const parsed = sizeChartSchema.safeParse(draft);
    if (!parsed.success) {
      const nameIssue = parsed.error.issues.some(i => i.path[0] === 'name');
      setSaveError(nameIssue ? tEditor('errorName') : tEditor('errorInvalid'));
      return;
    }
    setSaving(true);
    setSaveError(null);
    const { error: apiError } =
      editing === 'new'
        ? await apiPost(`/api/v1/stores/${storeId}/size-charts`, parsed.data)
        : await apiPut(`/api/v1/stores/${storeId}/size-charts/${editing}`, parsed.data);
    setSaving(false);
    if (apiError) {
      setSaveError(apiError.message || t('saveFailed'));
      return;
    }
    setEditing(null);
    await fetchCharts();
  };

  const remove = async (c: StoredSizeChart) => {
    const ok = await askConfirm({
      object: t('deleteObject', { name: sizeChartName(c, lang) }),
      consequence: t('deleteConsequence'),
      confirmLabel: t('deleteLabel'),
      tone: 'danger',
    });
    if (!ok) return;
    const { error: apiError } = await apiDelete(`/api/v1/stores/${storeId}/size-charts/${c.id}`);
    if (apiError) {
      setError(apiError.message || t('deleteFailed'));
      return;
    }
    if (editing === c.id) setEditing(null);
    await fetchCharts();
  };

  return (
    <AdminLayout
      title={t('title')}
      subtitle={t('subtitle')}
      mode="store_admin"
      storeId={storeId}
      actions={
        editing === null ? (
          <Button variant="default" size="md" type="button" onClick={openNew}>
            {t('addNew')}
          </Button>
        ) : undefined
      }
    >
      <div className="mx-auto page-reading space-y-6 px-4 py-6">
        {error && (
          <div
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive-ink"
          >
            {error}
          </div>
        )}

        {editing !== null && (
          <SizeChartEditor
            value={draft}
            onChange={setDraft}
            isNew={editing === 'new'}
            saving={saving}
            error={saveError}
            onSave={() => void save()}
            onCancel={() => setEditing(null)}
          />
        )}

        {loading ? (
          <p className="py-12 text-center text-sm text-muted-foreground">{t('loading')}</p>
        ) : (
          <LoadedList
            error={loadError}
            onRetry={() => void fetchCharts()}
            hasRows={charts.length > 0}
          >
            {charts.length === 0 ? (
              editing === null && (
                <div className="rounded-md border border-dashed py-12 text-center">
                  <p className="text-sm font-medium">{t('emptyTitle')}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{t('emptyBody')}</p>
                </div>
              )
            ) : (
              <ul className="divide-y rounded-md border bg-card shadow-sm">
                {charts.map(c => (
                  <li
                    key={c.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">
                        {sizeChartName(c, lang)}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {t('shape', { columns: c.columns.length, rows: c.rows.length })}
                        {' · '}
                        {c.unit === 'in' ? tEditor('unitIn') : tEditor('unitCm')}
                        {' · '}
                        {t('usedBy', {
                          products: c._count?.products ?? 0,
                          categories: c._count?.categories ?? 0,
                        })}
                      </p>
                    </div>
                    <div className="flex items-center gap-3 text-sm">
                      <Button
                        variant="link"
                        size="sm"
                        type="button"
                        onClick={() => setLinking(l => (l === c.id ? null : c.id))}
                        disabled={writing !== null}
                        aria-expanded={linking === c.id}
                        data-testid={`link-chart-${c.id}`}
                      >
                        {t('link')}
                      </Button>
                      <Button variant="link" size="sm" type="button" onClick={() => openEdit(c)}>
                        {t('edit')}
                      </Button>
                      <Button
                        variant="link"
                        size="sm"
                        type="button"
                        onClick={() => void remove(c)}
                        disabled={writing !== null}
                        className="text-destructive-ink"
                      >
                        {t('delete')}
                      </Button>
                    </div>
                    {linking === c.id && (
                      <div className="basis-full">
                        <SizeChartLinks
                          storeId={storeId}
                          chartId={c.id}
                          chartNames={Object.fromEntries(
                            charts.map(x => [x.id, sizeChartName(x, lang)])
                          )}
                          onLinked={() => void fetchCharts()}
                          onWriting={w => setWriting(w ? c.id : null)}
                        />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </LoadedList>
        )}
      </div>
    </AdminLayout>
  );
}
