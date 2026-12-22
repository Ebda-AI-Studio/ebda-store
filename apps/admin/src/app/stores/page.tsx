'use client';

import { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import { searchQueryHeaders } from '@ebda/shared';
import { Button } from '@/components/ui/Button';
import { AdminLayout } from '../../components/AdminLayout';
import { ErrorState } from '../../components/ErrorState';
import { apiGet } from '../../lib/api';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { useAuth } from '../../lib/auth';
import { useT } from '@/i18n/useT';
import { useDeleteStore } from './_components/useDeleteStore';
import { StoresFilters } from './_components/StoresFilters';
import { StoresGrid } from './_components/StoresGrid';
import { StoresTable } from './_components/StoresTable';
import { StoresSkeleton } from './_components/StoresSkeleton';
import { StoresEmpty } from './_components/StoresEmpty';
import { StoresPagination } from './_components/StoresPagination';
import type { Pagination, Store } from './_components/types';

export default function StoresPage() {
  const t = useT('stores.list');
  const { user } = useAuth();
  const isSuperAdmin = user?.role === 'super_admin';
  const [stores, setStores] = useState<Store[]>([]);
  const [pagination, setPagination] = useState<Pagination>({
    page: 1,
    limit: 10,
    total: 0,
    totalPages: 0,
  });
  const [query, setQuery] = useState({ page: 1, status: 'all', search: '' });
  const [reload, setReload] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<{ message?: string; kind: 'api' | 'network' } | null>(null);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search.trim(), 300);
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');

  const applySearch = useCallback((term: string) => {
    setQuery(previous =>
      previous.search === term ? previous : { ...previous, page: 1, search: term }
    );
  }, []);

  useEffect(() => {
    applySearch(debouncedSearch);
  }, [applySearch, debouncedSearch]);

  const retry = useCallback(() => setReload(previous => previous + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    let correctingPage = false;
    setError(null);
    setIsLoading(true);
    async function fetchStores() {
      try {
        const params = new URLSearchParams({
          page: String(query.page),
          limit: String(pagination.limit),
        });
        if (query.status !== 'all') params.set('status', query.status);

        const { data, error: apiError } = await apiGet<{
          stores: Store[];
          pagination: Pagination;
        }>(`/api/v1/admin/stores?${params}`, searchQueryHeaders(query.search), controller.signal);

        // Ignore superseded responses even if the transport has already resolved them.
        if (controller.signal.aborted) return;
        if (apiError) {
          setError({ kind: 'api', message: apiError.message });
        } else if (data) {
          const lastPage = Math.max(1, data.pagination?.totalPages ?? query.page);
          if (query.page > lastPage) {
            // A deletion can leave the current page outside the new count.
            correctingPage = true;
            setQuery(previous => (previous === query ? { ...previous, page: lastPage } : previous));
            return;
          }
          setStores(data.stores || []);
          setPagination(previous => ({ ...previous, ...data.pagination, page: query.page }));
        }
      } catch {
        if (!controller.signal.aborted) setError({ kind: 'network' });
      } finally {
        if (!controller.signal.aborted && !correctingPage) setIsLoading(false);
      }
    }
    void fetchStores();
    return () => controller.abort();
  }, [query, pagination.limit, reload]);

  const { requestDelete, dialog: deleteDialog } = useDeleteStore(retry);
  const onDelete = isSuperAdmin ? requestDelete : undefined;

  function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    const term = search.trim();
    setQuery(previous =>
      previous.page === 1 && previous.search === term
        ? previous
        : { ...previous, page: 1, search: term }
    );
  }

  function clearFilters() {
    setSearch('');
    setQuery({ page: 1, status: 'all', search: '' });
  }

  // A merchant with one shop has nothing to search or filter (QA 3534). The bar stays while a search or filter is on.
  const oneShop =
    !isSuperAdmin && pagination.total <= 1 && !search && !query.search && query.status === 'all';

  return (
    <AdminLayout
      title={t('title')}
      // No count before the first answer: the state starts at 0, so the page said "0 stores" over a list that was still loading.
      subtitle={
        isLoading || error
          ? undefined
          : query.status === 'all'
            ? // "on the platform" is the platform owner's view; a merchant counts their own stores
              t(isSuperAdmin ? 'subtitleCount' : 'subtitleCountOwn', { count: pagination.total })
            : t('subtitleFiltered', {
                count: pagination.total,
                status: t(`status.${query.status}`),
              })
      }
      actions={
        <Link href="/stores/new">
          <Button size="sm" className="gap-2 shadow-md shadow-sm">
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M12 4v16m8-8H4"
              />
            </svg>
            {t('createStore')}
          </Button>
        </Link>
      }
    >
      {!oneShop && (
        <StoresFilters
          search={search}
          setSearch={setSearch}
          statusFilter={query.status}
          setStatusFilter={status =>
            setQuery(previous =>
              previous.status === status ? previous : { ...previous, page: 1, status }
            )
          }
          viewMode={viewMode}
          setViewMode={setViewMode}
          onSearchSubmit={handleSearch}
        />
      )}

      {/* Error State */}
      {error && !isLoading && (
        <ErrorState
          title={t('errorTitle')}
          message={error.message || t(error.kind === 'network' ? 'errorNetwork' : 'errorDefault')}
          onRetry={retry}
        />
      )}

      {/* Loading State */}
      {!error && isLoading ? (
        <StoresSkeleton viewMode={viewMode} />
      ) : !error && stores.length > 0 ? (
        <>
          {viewMode === 'grid' ? (
            <StoresGrid stores={stores} onDelete={onDelete} />
          ) : (
            <StoresTable stores={stores} onDelete={onDelete} />
          )}
          <StoresPagination
            pagination={pagination}
            onPageChange={page => setQuery(previous => ({ ...previous, page }))}
          />
        </>
      ) : !error ? (
        <StoresEmpty
          search={query.search}
          statusFilter={query.status}
          onClearFilters={clearFilters}
        />
      ) : null}
      {isSuperAdmin && deleteDialog}
    </AdminLayout>
  );
}
