'use client';

/**
 * Super-admin closed stores — /closed-stores.
 *
 * Which stores their owners closed, who the owner is (name, email, phone, so the platform owner can reach them before the data
 * is purged) and the earliest date the closed-store purge may wipe each one. Read-only.
 *
 * Route guard: super_admin only (RequireSuperAdmin + the API's authorize('super_admin')).
 */

import { useCallback, useEffect, useState } from 'react';
import { useLocale } from 'next-intl';
import { Badge } from '@ebda/ui';
import { withNumerals } from '@ebda/shared';
import { AdminLayout } from '../../components/AdminLayout';
import { RequireSuperAdmin } from '../../components/RequireSuperAdmin';
import { DataTable, type DataTableColumn } from '../../components/mobile/DataTable';
import { Button } from '../../components/ui/Button';
import { apiGet } from '../../lib/api';
import { useT } from '../../i18n/useT';

interface ClosedStoreRow {
  id: string;
  name: string;
  nameAr: string | null;
  slug: string;
  plan: string;
  createdAt: string | null;
  closedAt: string;
  owner: { name: string; email: string; phone: string | null } | null;
  ownerLookup: 'ok' | 'gone' | 'unavailable';
  purgeEarliestAt: string | null;
  purgeDue: boolean | null;
}

// 44 px tap target on every contact link
const LINK =
  'inline-flex min-h-11 items-center text-start text-primary-ink underline-offset-2 hover:underline md:whitespace-nowrap';

function ClosedStoresInner() {
  const t = useT('closedStores');
  const locale = useLocale();
  const [rows, setRows] = useState<ClosedStoreRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSize] = useState(20);

  const fmt = (iso: string | null) =>
    iso
      ? // Many stores on one platform page, so no store's clock: the platform's own, Cairo.
        new Date(iso).toLocaleDateString(
          locale === 'ar' ? 'ar-EG' : 'en-GB',
          withNumerals({ timeZone: 'Africa/Cairo' })
        )
      : '—';

  const load = useCallback(async () => {
    setLoading(true);
    const { data, error } = await apiGet<{
      stores: ClosedStoreRow[];
      total: number;
      pageSize: number;
    }>(`/api/v1/admin/closed-stores?page=${page}`);
    setLoadError(!!error);
    setRows(data?.stores ?? []);
    setTotal(data?.total ?? 0);
    setPageSize(data?.pageSize ?? 20);
    setLoading(false);
  }, [page]);

  useEffect(() => {
    load();
  }, [load]);

  const columns: DataTableColumn<ClosedStoreRow>[] = [
    {
      header: t('columns.store'),
      primaryOnMobile: true,
      cell: r => (
        <span className="block">
          <span className="font-medium text-foreground">
            {locale === 'ar' && r.nameAr ? r.nameAr : r.name}
          </span>
          {/* bdi, not dir on the block: the slug stays under the name in Arabic too */}
          <span className="block font-mono text-sm text-muted-foreground md:whitespace-nowrap">
            <bdi dir="ltr">{r.slug}</bdi>
          </span>
        </span>
      ),
    },
    {
      header: t('columns.plan'),
      mobileBadge: true,
      cell: r => <Badge variant="secondary">{r.plan}</Badge>,
    },
    {
      header: t('columns.owner'),
      cell: r =>
        r.owner ? (
          // ph-no-capture: the owner's name, email and phone never go to analytics click capture
          <span className="ph-no-capture font-medium text-foreground">{r.owner.name}</span>
        ) : (
          <span className="text-muted-foreground">
            {r.ownerLookup === 'unavailable' ? t('ownerUnavailable') : t('ownerGone')}
          </span>
        ),
    },
    {
      header: t('columns.contact'),
      cell: r =>
        r.owner ? (
          // no aria-label with the owner's name: error-tracking click breadcrumbs record it. The visible address is the name.
          <span className="ph-no-capture flex flex-col">
            <a dir="ltr" className={LINK} href={`mailto:${r.owner.email}`}>
              {r.owner.email}
            </a>
            {r.owner.phone ? (
              <a dir="ltr" className={LINK} href={`tel:${r.owner.phone}`}>
                {r.owner.phone}
              </a>
            ) : (
              <span className="text-sm text-muted-foreground">{t('noPhone')}</span>
            )}
          </span>
        ) : (
          '—'
        ),
    },
    {
      header: t('columns.created'),
      hideOnMobile: true,
      cell: r => <span className="text-muted-foreground">{fmt(r.createdAt)}</span>,
    },
    {
      header: t('columns.closed'),
      cell: r => <span className="text-muted-foreground">{fmt(r.closedAt)}</span>,
    },
    {
      header: t('columns.purge'),
      cell: r =>
        r.purgeEarliestAt === null ? (
          <span className="text-muted-foreground">{t('purgeUnknown')}</span>
        ) : r.purgeDue ? (
          <Badge variant="warning">{t('purgeDue', { date: fmt(r.purgeEarliestAt) })}</Badge>
        ) : (
          <span className="text-muted-foreground">
            <span className="block">{t('purgeNotYetDue')}</span>
            <span className="block text-sm">{fmt(r.purgeEarliestAt)}</span>
          </span>
        ),
    },
  ];

  return (
    <div className="p-4 sm:p-6">
      <p className="mb-4 text-sm text-muted-foreground">{t('purgeHint')}</p>
      {loading ? (
        <div className="rounded-lg border border-border px-3 py-6 text-center text-muted-foreground">
          {t('loading')}
        </div>
      ) : (
        <DataTable<ClosedStoreRow>
          ariaLabel={t('title')}
          columns={columns}
          rows={rows}
          rowKey={r => r.id}
          emptyState={
            loadError ? (
              <div
                role="alert"
                className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-6 text-center text-destructive-ink"
              >
                <p className="mb-3">{t('loadFailed')}</p>
                <Button variant="outline" onClick={() => load()}>
                  {t('retry')}
                </Button>
              </div>
            ) : (
              <div className="rounded-lg border border-border px-3 py-6 text-center text-muted-foreground">
                {t('empty')}
              </div>
            )
          }
        />
      )}
      {total > pageSize && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">
            {t('paginationShowing', {
              from: (page - 1) * pageSize + 1,
              to: Math.min(page * pageSize, total),
              total,
            })}
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              disabled={loading || page === 1}
              onClick={() => setPage(p => p - 1)}
            >
              {t('previous')}
            </Button>
            <Button
              variant="outline"
              disabled={loading || page * pageSize >= total}
              onClick={() => setPage(p => p + 1)}
            >
              {t('next')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function ClosedStoresPage() {
  const t = useT('closedStores');
  return (
    <AdminLayout title={t('title')} subtitle={t('subtitle')} mode="super_admin">
      <RequireSuperAdmin>
        <ClosedStoresInner />
      </RequireSuperAdmin>
    </AdminLayout>
  );
}
