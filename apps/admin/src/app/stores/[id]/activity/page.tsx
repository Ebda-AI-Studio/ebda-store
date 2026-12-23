'use client';

import { useParams, useRouter } from 'next/navigation';
import { storeTimeZone } from '@/lib/store-time';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { AdminLayout } from '../../../../components/AdminLayout';
import { apiGet } from '../../../../lib/api';
import { useAuth } from '../../../../lib/auth';
import { useT } from '@/i18n/useT';
import { intlLocaleForUi } from '@/lib/format';
import { activityActionLabel, activityDetail, activityEntityLabel } from '@/lib/audit-labels';

interface ActivityItem {
  id: string;
  at: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  actor: { name: string; role: string } | null;
  ip: string | null;
  details: Record<string, string | number | boolean | null>;
}
interface ActivityPage {
  items: ActivityItem[];
  nextCursor: string | null;
}

/**
 * The detail pairs worth showing. The gold-rate feed rows carry raw piaster values and basis points that mean nothing to an owner
 * (and the technical `via` marker of a super-admin read is noise), so those rows show no detail line.
 */
function shownDetails(i: ActivityItem): Array<[string, string | number | boolean | null]> {
  if (i.action.startsWith('gold_rate.')) return [];
  return Object.entries(i.details).filter(([k]) => k !== 'via');
}

/** Store activity log (A24, team.audit-log): read-only, newest first, owner / store_admin only. The API masks every contact field. */
export default function StoreActivityPage() {
  const params = useParams();
  const storeId = params?.id as string;
  const router = useRouter();
  const { user } = useAuth();
  const t = useT('activity');
  const ta = useT('audit'); // the label map the platform audit log uses (one map for both logs)
  const [automatic, setAutomatic] = useState(false);
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (user && user.role !== 'store_admin' && user.role !== 'super_admin') {
      router.replace(`/stores/${storeId}`);
    }
  }, [user, storeId, router]);

  const allowed = user?.role === 'store_admin' || user?.role === 'super_admin';

  const load = useCallback(
    async (after: string | null) => {
      setLoading(true);
      setError(false);
      const qs = new URLSearchParams();
      if (after) qs.set('cursor', after);
      if (automatic) qs.set('automatic', '1');
      const q = qs.size ? `?${qs.toString()}` : '';
      const { data, error: err } = await apiGet<ActivityPage>(
        `/api/v1/stores/${storeId}/activity${q}`
      );
      if (err || !data) setError(true);
      else {
        setItems(prev => (after ? [...prev, ...data.items] : data.items));
        setCursor(data.nextCursor);
      }
      setLoading(false);
    },
    [storeId, automatic]
  );
  useEffect(() => {
    // Staff never fire the request (the API would answer 403); they are redirected above.
    if (allowed) void load(null);
  }, [load, allowed]);

  const when = (iso: string) =>
    new Date(iso).toLocaleString(intlLocaleForUi(), {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: storeTimeZone(),
    });

  return (
    <AdminLayout title={t('title')} subtitle={t('subtitle')}>
      <label className="mb-4 flex min-h-11 items-center gap-2 text-sm text-muted-foreground">
        <input
          type="checkbox"
          className="size-5"
          checked={automatic}
          onChange={e => setAutomatic(e.target.checked)}
        />
        {t('showAutomatic')}
      </label>
      {error && (
        <div
          role="alert"
          className="mb-6 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive-ink"
        >
          {t('error')}
        </div>
      )}
      {!loading && !error && items.length === 0 && (
        <p className="text-sm text-muted-foreground">{t('empty')}</p>
      )}
      {items.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          {/* A phone has no room for four columns: each row stacks, and the headings stay for wide screens. */}
          <table className="block w-full text-sm md:table" aria-label={t('tableLabel')}>
            <thead className="hidden text-start text-xs text-muted-foreground md:table-header-group">
              <tr>
                <th className="px-4 py-3 text-start font-medium">{t('colWhen')}</th>
                <th className="px-4 py-3 text-start font-medium">{t('colWho')}</th>
                <th className="px-4 py-3 text-start font-medium">{t('colWhat')}</th>
                <th className="px-4 py-3 text-start font-medium">{t('colNetwork')}</th>
              </tr>
            </thead>
            <tbody className="block md:table-row-group">
              {items.map(i => (
                <tr key={i.id} className="block border-t border-border align-top md:table-row">
                  <td className="block px-4 pt-3 text-muted-foreground md:table-cell md:whitespace-nowrap md:py-3 md:text-foreground">
                    {when(i.at)}
                  </td>
                  <td className="block px-4 pt-1 md:table-cell md:py-3">
                    {i.actor?.name || t('system')}
                  </td>
                  <td className="block break-words px-4 pt-1 md:table-cell md:py-3">
                    <span className="font-medium text-foreground">
                      {activityActionLabel(i.action, ta)}
                    </span>
                    <span className="ms-2 text-muted-foreground">
                      {activityEntityLabel(i.resourceType, ta)}
                    </span>
                    {shownDetails(i).length > 0 && (
                      <p className="mt-1 text-sm text-muted-foreground">
                        {shownDetails(i)
                          .map(([k, v]) => activityDetail(k, v, ta))
                          .join(' · ')}
                      </p>
                    )}
                  </td>
                  <td className="block px-4 pb-3 pt-1 text-sm md:table-cell md:py-3">
                    <span className="text-muted-foreground md:hidden">{t('colNetwork')}: </span>
                    <bdi dir="ltr" className="font-mono">
                      {i.ip ?? '-'}
                    </bdi>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {cursor && (
        <Button
          className="mt-4"
          variant="outline"
          disabled={loading}
          onClick={() => void load(cursor)}
        >
          {loading ? t('loading') : t('loadMore')}
        </Button>
      )}
    </AdminLayout>
  );
}
