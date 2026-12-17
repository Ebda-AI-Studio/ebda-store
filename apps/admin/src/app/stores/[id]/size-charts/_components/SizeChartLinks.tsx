'use client';

/**
 * Link one size chart to categories and products from the chart's own page (register 3416, finding 23).
 *
 * Writes `sizeChartId` through the existing category / product updates (partial updates: nothing else is sent), so
 * the tenant checks and the cache busting those routes already do apply. A product that has its own chart keeps the
 * choice it is given here; a category's chart is what its other products inherit.
 */

import { useEffect, useState } from 'react';
import { useLocale } from 'next-intl';
import { useT } from '@/i18n/useT';
import { Button } from '@/components/ui/Button';
import { FIELD_CLASSES } from '@/components/ui/tokens';
import { apiGet, apiPut } from '../../../../../lib/api';

interface Named {
  id: string;
  name: string;
  nameAr?: string | null;
  sku?: string | null;
}

const rowClass = 'flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 text-sm';

export function SizeChartLinks({
  storeId,
  chartId,
  onLinked,
}: {
  storeId: string;
  chartId: string;
  /** Called after any write went through, so the page re-reads the counts. */
  onLinked: () => void;
}) {
  const t = useT('sizeCharts.links');
  const lang = useLocale() === 'en' ? 'en' : 'ar';
  const label = (x: Named) => (lang === 'ar' && x.nameAr ? x.nameAr : x.name);

  const [categories, setCategories] = useState<Named[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Named[] | null>(null);
  // `c:<id>` / `p:<id>` so a category and a product never collide.
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [known, setKnown] = useState<Record<string, Named>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    void apiGet<{ categories: Named[] }>(`/api/v1/stores/${storeId}/categories`).then(r => {
      if (!alive) return;
      if (r.error) setLoadFailed(true);
      else setCategories(r.data?.categories ?? []);
    });
    return () => {
      alive = false;
    };
  }, [storeId]);

  const toggle = (key: string, item?: Named) => {
    setPicked(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    if (item) setKnown(k => ({ ...k, [key]: item }));
  };

  const search = async () => {
    const q = query.trim();
    if (!q) return setFound(null);
    const r = await apiGet<{ products: Named[] }>(
      `/api/v1/stores/${storeId}/products?${new URLSearchParams({ search: q, limit: '20' })}`
    );
    setFound(r.error ? [] : (r.data?.products ?? []));
  };

  const link = async () => {
    setBusy(true);
    setMessage(null);
    const keys = [...picked];
    const failed: string[] = [];
    let done = 0;
    for (const key of keys) {
      const [kind, id] = [key[0], key.slice(2)];
      const url = `/api/v1/stores/${storeId}/${kind === 'c' ? 'categories' : 'products'}/${id}`;
      const r = await apiPut(url, { sizeChartId: chartId });
      if (r.error) failed.push(key);
      else done += 1;
    }
    setBusy(false);
    setPicked(new Set(failed));
    if (done > 0) onLinked();
    setMessage(
      failed.length > 0
        ? { kind: 'error', text: t('someFailed', { count: failed.length }) }
        : { kind: 'ok', text: t('linked', { count: done }) }
    );
  };

  return (
    <div className="space-y-4 border-t bg-muted/20 px-4 py-4" data-testid="size-chart-links">
      <p className="text-xs text-muted-foreground">{t('hint')}</p>

      <fieldset className="space-y-1">
        <legend className="text-sm font-semibold text-foreground">{t('categories')}</legend>
        {loadFailed && (
          <p role="alert" className="text-sm text-destructive-ink">
            {t('loadFailed')}
          </p>
        )}
        {categories.map(c => (
          <label key={c.id} className={rowClass}>
            <input
              type="checkbox"
              className="h-5 w-5 accent-primary"
              checked={picked.has(`c:${c.id}`)}
              onChange={() => toggle(`c:${c.id}`)}
              aria-label={label(c)}
            />
            <span>{label(c)}</span>
          </label>
        ))}
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold text-foreground">{t('products')}</legend>
        <form
          className="flex gap-2"
          onSubmit={e => {
            e.preventDefault();
            void search();
          }}
        >
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={t('searchPlaceholder')}
            aria-label={t('searchPlaceholder')}
            className={FIELD_CLASSES}
          />
          <Button type="submit" variant="outline" size="md">
            {t('searchButton')}
          </Button>
        </form>
        {found && found.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('noProducts')}</p>
        )}
        {(found ?? []).map(p => (
          <label key={p.id} className={rowClass}>
            <input
              type="checkbox"
              className="h-5 w-5 accent-primary"
              checked={picked.has(`p:${p.id}`)}
              onChange={() => toggle(`p:${p.id}`, p)}
              aria-label={`${label(p)}${p.sku ? ` (${p.sku})` : ''}`}
            />
            <span>
              {label(p)}
              {p.sku && <span className="ms-2 text-xs text-muted-foreground">{p.sku}</span>}
            </span>
          </label>
        ))}
        {/* ticked products stay visible when a new search replaces the result list */}
        {[...picked]
          .filter(k => k.startsWith('p:') && !(found ?? []).some(p => `p:${p.id}` === k))
          .map(k => (
            <label key={k} className={rowClass}>
              <input
                type="checkbox"
                className="h-5 w-5 accent-primary"
                checked
                onChange={() => toggle(k)}
                aria-label={known[k] ? label(known[k]!) : k}
              />
              <span>{known[k] ? label(known[k]!) : k}</span>
            </label>
          ))}
      </fieldset>

      {message && (
        <p
          role={message.kind === 'error' ? 'alert' : 'status'}
          className={`text-sm ${message.kind === 'error' ? 'text-destructive-ink' : 'text-foreground'}`}
        >
          {message.text}
        </p>
      )}
      <Button
        type="button"
        onClick={() => void link()}
        disabled={picked.size === 0 || busy}
        isLoading={busy}
      >
        {t('linkButton', { count: picked.size })}
      </Button>
    </div>
  );
}
