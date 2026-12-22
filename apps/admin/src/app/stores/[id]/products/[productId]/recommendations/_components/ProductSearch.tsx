'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import Image from 'next/image';
import { Input } from '@ebda/ui';
import { useLocale } from 'next-intl';
import { useT } from '@/i18n/useT';
import { apiGet } from '../../../../../../../lib/api';
import { ErrorState } from '@/components/ErrorState';

export interface ProductSummary {
  id: string;
  name: string;
  nameAr?: string | null;
  price: number;
  images: { url: string }[];
  status: string;
}

interface ProductSearchProps {
  storeId: string;
  onSelect: (product: ProductSummary) => void;
  excludeIds: string[];
  disabled?: boolean;
}

export function ProductSearch({ storeId, onSelect, excludeIds, disabled }: ProductSearchProps) {
  const t = useT('products.recommendations.search');
  const locale = useLocale();
  const isRtl = locale === 'ar';
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ProductSummary[]>([]);
  const [searching, setSearching] = useState(false);
  const [open, setOpen] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Retry runs the search again through the effect below, so it can be cancelled like any other.
  const [attempt, setAttempt] = useState(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const search = useCallback(
    async (q: string, signal: AbortSignal) => {
      if (!q.trim()) {
        setResults([]);
        setOpen(false);
        setSearching(false);
        return;
      }
      setSearching(true);
      try {
        const { data, error } = await apiGet<{ products: ProductSummary[] }>(
          `/api/v1/stores/${storeId}/products?search=${encodeURIComponent(q)}&limit=25`,
          undefined,
          signal
        );
        if (signal.aborted) return; // a newer search replaced this one
        // A failed search is not "no results".
        setLoadError(error ? error.message : null);
        const filtered = (data?.products ?? []).filter(p => !excludeIds.includes(p.id));
        setResults(filtered);
        setOpen(true);
      } catch {
        if (!signal.aborted) setResults([]);
      } finally {
        if (!signal.aborted) setSearching(false);
      }
    },
    [storeId, excludeIds]
  );

  useEffect(() => {
    const controller = new AbortController();
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => search(query, controller.signal), 300);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      controller.abort();
    };
  }, [query, search, attempt]);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleSelect = (product: ProductSummary) => {
    onSelect(product);
    setQuery('');
    setResults([]);
    setOpen(false);
  };

  return (
    <div ref={containerRef} className="relative">
      <label className="block text-sm font-medium text-foreground mb-1">{t('label')}</label>
      <div className="relative">
        <Input
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder={t('placeholder')}
          disabled={disabled}
          onFocus={() => results.length > 0 && setOpen(true)}
        />
        {searching && (
          <div className="absolute end-3 top-1/2 -translate-y-1/2">
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        )}
      </div>

      {open && !searching && loadError !== null && (
        <div className="absolute z-10 mt-1 w-full rounded-lg border bg-card shadow-md px-3">
          <ErrorState compact message={loadError} onRetry={() => setAttempt(n => n + 1)} />
        </div>
      )}

      {open && results.length > 0 && (
        <div className="absolute z-10 mt-1 w-full rounded-lg border bg-card shadow-md max-h-60 overflow-y-auto overscroll-contain">
          {results.map(product => (
            <button
              key={product.id}
              type="button"
              onClick={() => handleSelect(product)}
              data-ui="row"
              className="flex w-full items-center gap-3 px-3 py-2 hover:bg-muted text-start"
            >
              <div className="h-8 w-8 rounded-md bg-muted overflow-hidden flex-shrink-0">
                {product.images?.[0] ? (
                  <Image
                    src={product.images[0].url}
                    alt={
                      isRtl ? product.nameAr || product.name : product.name || product.nameAr || ''
                    }
                    width={32}
                    height={32}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="h-full w-full flex items-center justify-center text-muted-foreground">
                    <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={1.5}
                        d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
                      />
                    </svg>
                  </div>
                )}
              </div>
              <span className="text-sm text-foreground truncate">
                {isRtl ? product.nameAr || product.name : product.name || product.nameAr}
              </span>
            </button>
          ))}
        </div>
      )}

      {open && !searching && loadError === null && query.trim() && results.length === 0 && (
        <div className="absolute z-10 mt-1 w-full rounded-lg border bg-card shadow-md px-3 py-4 text-center text-sm text-muted-foreground">
          {t('noResults')}
        </div>
      )}
    </div>
  );
}
