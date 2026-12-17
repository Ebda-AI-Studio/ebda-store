'use client';

/**
 * Link one size chart to categories and products from the chart's own page (register 3416, finding 23).
 *
 * Writes `sizeChartId` through the existing category / product updates (partial updates: nothing else is sent), so
 * the tenant checks and the cache busting those routes already do apply. Each row shows the chart it has now, and
 * replacing another chart is asked about first. A product that has its own chart keeps the choice it is given here;
 * a category's chart is what its other products inherit.
 */

import { useEffect, useState } from 'react';
import { useLocale } from 'next-intl';
import { useT } from '@/i18n/useT';
import { useConfirm } from '@/hooks/useConfirm';
import { Button } from '@/components/ui/Button';
import { FIELD_CLASSES } from '@/components/ui/tokens';
import { apiGet, apiPut } from '../../../../../lib/api';

interface Named {
  id: string;
  name: string;
  nameAr?: string | null;
  sku?: string | null;
  /** The chart this row uses now (the list endpoints return the full row). */
  sizeChartId?: string | null;
}

const rowClass = 'flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 text-sm';

export function SizeChartLinks({
  storeId,
  chartId,
  chartNames,
  onLinked,
}: {
  storeId: string;
  chartId: string;
  /** Chart id -> its name in the admin's language, to say which chart a row has now. */
  chartNames: Record<string, string>;
  /** Called after any write went through, so the page re-reads the counts. */
  onLinked: () => void;
}) {
  const t = useT('sizeCharts.links');
  const askConfirm = useConfirm();
  const lang = useLocale() === 'en' ? 'en' : 'ar';
  const label = (x: Named) => (lang === 'ar' && x.nameAr ? x.nameAr : x.name);

  const [categories, setCategories] = useState<Named[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Named[] | null>(null);
  const [searchFailed, setSearchFailed] = useState(false);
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

  const itemOf = (key: string): Named | undefined =>
    key.startsWith('c:')
      ? categories.find(c => `c:${c.id}` === key)
      : (known[key] ?? (found ?? []).find(p => `p:${p.id}` === key));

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
    setSearchFailed(false);
    if (!q) return setFound(null);
    const r = await apiGet<{ products: Named[] }>(
      `/api/v1/stores/${storeId}/products?${new URLSearchParams({ search: q, limit: '20' })}`
    );
    if (r.error) {
      // not "No product found": the search itself did not work
      setSearchFailed(true);
      return setFound(null);
    }
    setFound(r.data?.products ?? []);
  };

  /** The chart a row has now, when it is another one than this page's. */
  const otherChartOf = (x: Named | undefined) =>
    x?.sizeChartId && x.sizeChartId !== chartId ? x.sizeChartId : null;
  const noteOf = (x: Named) => {
    if (x.sizeChartId === chartId) return t('alreadyThis');
    const other = otherChartOf(x);
    return other ? t('currentChart', { name: chartNames[other] ?? t('anotherChart') }) : null;
  };

  const link = async () => {
    const keys = [...picked];
    const replacing = keys.filter(k => otherChartOf(itemOf(k)));
    if (replacing.length > 0) {
      const ok = await askConfirm({
        object: t('replaceObject', { count: replacing.length }),
        consequence: t('replaceConsequence'),
        confirmLabel: t('replaceLabel'),
        tone: 'danger',
      });
      if (!ok) return;
    }
    setBusy(true);
    setMessage(null);
    const failed: string[] = [];
    const linked = new Set<string>();
    for (const key of keys) {
      const [kind, id] = [key[0], key.slice(2)];
      const url = `/api/v1/stores/${storeId}/${kind === 'c' ? 'categories' : 'products'}/${id}`;
      const r = await apiPut(url, { sizeChartId: chartId });
      if (r.error) failed.push(key);
      else linked.add(key);
    }
    setBusy(false);
    setPicked(new Set(failed));
    // what the rows say they have now
    const mark = (x: Named, prefix: 'c' | 'p') =>
      linked.has(`${prefix}:${x.id}`) ? { ...x, sizeChartId: chartId } : x;
    setCategories(cs => cs.map(c => mark(c, 'c')));
    setFound(fs => (fs ? fs.map(p => mark(p, 'p')) : fs));
    setKnown(
      k => Object.fromEntries(Object.entries(k).map(([key, x]) => [key, mark(x, 'p')])) as typeof k
    );
    if (linked.size > 0) onLinked();
    setMessage(
      failed.length > 0
        ? { kind: 'error', text: t('someFailed', { count: failed.length }) }
        : { kind: 'ok', text: t('linked', { count: linked.size }) }
    );
  };

  const row = (key: string, x: Named, checked: boolean, onChange: () => void, name: string) => {
    const note = noteOf(x);
    return (
      <label key={key} className={rowClass}>
        <input
          type="checkbox"
          className="h-5 w-5 accent-primary"
          checked={checked}
          onChange={onChange}
          // the selection is what the running writes were started with: it is not changed under them
          disabled={busy}
          aria-label={name}
        />
        <span>
          {label(x)}
          {x.sku && <span className="ms-2 text-sm text-muted-foreground">{x.sku}</span>}
          {note && <span className="ms-2 text-sm text-muted-foreground">{note}</span>}
        </span>
      </label>
    );
  };

  return (
    <div className="space-y-4 border-t bg-muted/20 px-4 py-4" data-testid="size-chart-links">
      <p className="text-sm text-muted-foreground">{t('hint')}</p>

      <fieldset className="space-y-1">
        <legend className="text-sm font-semibold text-foreground">{t('categories')}</legend>
        {loadFailed && (
          <p role="alert" className="text-sm text-destructive-ink">
            {t('loadFailed')}
          </p>
        )}
        {categories.map(c =>
          row(`c:${c.id}`, c, picked.has(`c:${c.id}`), () => toggle(`c:${c.id}`), label(c))
        )}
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
        {searchFailed && (
          <p role="alert" className="text-sm text-destructive-ink">
            {t('searchFailed')}
          </p>
        )}
        {found && found.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('noProducts')}</p>
        )}
        {(found ?? []).map(p =>
          row(
            `p:${p.id}`,
            p,
            picked.has(`p:${p.id}`),
            () => toggle(`p:${p.id}`, p),
            `${label(p)}${p.sku ? ` (${p.sku})` : ''}`
          )
        )}
        {/* ticked products stay visible when a new search replaces the result list */}
        {[...picked]
          .filter(k => k.startsWith('p:') && !(found ?? []).some(p => `p:${p.id}` === k))
          .map(k => {
            const x = known[k];
            return x ? row(k, x, true, () => toggle(k), label(x)) : null;
          })}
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
