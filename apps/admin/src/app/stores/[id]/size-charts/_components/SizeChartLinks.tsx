'use client';

/**
 * Link one size chart to categories and products from the chart's own page (register 3416, finding 23).
 *
 * Writes `sizeChartId` through the existing category / product updates (partial updates: nothing else is sent), so
 * the tenant checks and the cache busting those routes already do apply. Each row shows the chart it has now, and
 * replacing another chart is asked about first. A product that has its own chart keeps the choice it is given here;
 * a category's chart is what its other products inherit.
 */

import { useEffect, useRef, useState } from 'react';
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

/** The API allows 30 writes a minute per merchant (`writeLimiter`); this panel keeps below it so other work is not starved. */
const WRITES_PER_WINDOW = 24;
const WRITE_WINDOW_MS = 60_000;
/** A 429 answer is waited out this many times per row before the row counts as failed. */
const RETRIES = 3;
const isRateLimited = (e: { code?: string; status?: number }) =>
  e.status === 429 || e.code === 'RATE_LIMITED';

const rowClass = 'flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 text-sm';

export function SizeChartLinks({
  storeId,
  chartId,
  chartNames,
  onLinked,
  onWriting,
}: {
  storeId: string;
  chartId: string;
  /** Chart id -> its name in the admin's language, to say which chart a row has now. */
  chartNames: Record<string, string>;
  /** Called after any write went through, so the page re-reads the counts. */
  onLinked: () => void;
  /** True while the paced writes run: the page keeps the panel open and warns on leaving until it is false again. */
  onWriting?: (writing: boolean) => void;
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
  const [searching, setSearching] = useState(false);
  const [resultPage, setResultPage] = useState({ query: '', page: 1, totalPages: 1 });
  const searchVersion = useRef(0);
  // Only explicit changes are staged; a saved link is checked without becoming an unlink target.
  const [edited, setEdited] = useState<Record<string, boolean>>({});
  const [known, setKnown] = useState<Record<string, Named>>({});
  const [busy, setBusy] = useState(false);
  const onWritingRef = useRef(onWriting);
  onWritingRef.current = onWriting;
  useEffect(() => {
    onWritingRef.current?.(busy);
  }, [busy]);
  // A panel that goes away mid-loop never reports "done": clear the page's flag, or it stays locked for good.
  useEffect(() => () => onWritingRef.current?.(false), []);
  // When this panel's recent writes went out (rolling minute), to pace the next ones.
  const sentAt = useRef<number[]>([]);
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
    key.startsWith('c:') ? categories.find(c => `c:${c.id}` === key) : known[key];

  const checked = (key: string, item: Named) => edited[key] ?? item.sizeChartId === chartId;
  const stage = (items: Record<string, Named>, next: boolean) => {
    setEdited(prev => {
      const changes = { ...prev };
      for (const [key, item] of Object.entries(items)) {
        if (next === (item.sizeChartId === chartId)) delete changes[key];
        else changes[key] = next;
      }
      return changes;
    });
  };

  const search = async (q: string, page = 1) => {
    const version = ++searchVersion.current;
    setSearchFailed(false);
    if (!q) {
      setSearching(false);
      setFound(null);
      return;
    }
    setSearching(true);
    const r = await apiGet<{
      products: Named[];
      meta?: { totalPages: number };
      pagination?: { totalPages: number };
    }>(
      `/api/v1/stores/${storeId}/products?${new URLSearchParams({
        search: q,
        page: String(page),
        limit: '20',
      })}`
    );
    if (version !== searchVersion.current) return;
    setSearching(false);
    if (r.error) {
      setSearchFailed(true);
      return;
    }
    const products = r.data?.products ?? [];
    setFound(products);
    setResultPage({
      query: q,
      page,
      totalPages: (r.data?.meta ?? r.data?.pagination)?.totalPages ?? 1,
    });
    setKnown(k => ({ ...k, ...Object.fromEntries(products.map(p => [`p:${p.id}`, p])) }));
  };

  /** The chart a row has now, when it is another one than this page's. */
  const otherChartOf = (x: Named | undefined) =>
    x?.sizeChartId && x.sizeChartId !== chartId ? x.sizeChartId : null;
  const noteOf = (x: Named) => {
    if (x.sizeChartId === chartId) return t('alreadyThis');
    const other = otherChartOf(x);
    return other ? t('currentChart', { name: chartNames[other] ?? t('anotherChart') }) : null;
  };

  const linkable = Object.keys(edited).filter(k => {
    const item = itemOf(k);
    return edited[k] && item && item.sizeChartId !== chartId;
  });
  const unlinkable = Object.keys(edited).filter(
    k => !edited[k] && itemOf(k)?.sizeChartId === chartId
  );

  const link = async () => {
    const replacing = linkable.filter(k => otherChartOf(itemOf(k)));
    if (replacing.length > 0) {
      const ok = await askConfirm({
        object: t('replaceObject', { count: replacing.length }),
        consequence: t('replaceConsequence'),
        confirmLabel: t('replaceLabel'),
        tone: 'danger',
      });
      if (!ok) return;
    }
    await write(linkable, chartId);
  };

  const unlink = async () => {
    const ok = await askConfirm({
      object: t('unlinkObject', { count: unlinkable.length }),
      consequence: t('unlinkConsequence'),
      confirmLabel: t('unlinkLabel'),
      tone: 'danger',
    });
    if (ok) await write(unlinkable, null);
  };

  /** Writes `sizeChartId` (this chart, or null to unlink) to each key in turn; a refused row stays ticked. */
  const write = async (keys: string[], value: string | null) => {
    setBusy(true);
    setMessage(null);
    const failed: string[] = [];
    const done = new Set<string>();
    for (const key of keys) {
      const [kind, id] = [key[0], key.slice(2)];
      const url = `/api/v1/stores/${storeId}/${kind === 'c' ? 'categories' : 'products'}/${id}`;
      if (keys.length > 1)
        setMessage({ kind: 'ok', text: t('progress', { done: done.size, total: keys.length }) });
      // Stay under the API's write limit (30 a minute, shared with the rest of the admin): wait for room first.
      const room = () => {
        const now = Date.now();
        sentAt.current = sentAt.current.filter(s => now - s < WRITE_WINDOW_MS);
        return sentAt.current.length < WRITES_PER_WINDOW
          ? 0
          : sentAt.current[0]! + WRITE_WINDOW_MS - now;
      };
      let wait = room();
      while (wait > 0) {
        setMessage({ kind: 'ok', text: t('waiting', { done: done.size, total: keys.length }) });
        await new Promise(r => setTimeout(r, wait));
        wait = room();
      }
      let r = await apiPut(url, { sizeChartId: value });
      sentAt.current.push(Date.now());
      // Rate limited anyway (other writes use the same budget): wait out the window and ask again for this row.
      for (let tries = 0; r.error && isRateLimited(r.error) && tries < RETRIES; tries++) {
        setMessage({ kind: 'ok', text: t('waiting', { done: done.size, total: keys.length }) });
        await new Promise(res => setTimeout(res, WRITE_WINDOW_MS));
        r = await apiPut(url, { sizeChartId: value });
        sentAt.current.push(Date.now());
      }
      if (r.error) failed.push(key);
      else done.add(key);
    }
    setBusy(false);
    setEdited(prev => Object.fromEntries(Object.entries(prev).filter(([key]) => !done.has(key))));
    // what the rows say they have now
    const mark = (x: Named, prefix: 'c' | 'p') =>
      done.has(`${prefix}:${x.id}`) ? { ...x, sizeChartId: value } : x;
    setCategories(cs => cs.map(c => mark(c, 'c')));
    setFound(fs => (fs ? fs.map(p => mark(p, 'p')) : fs));
    setKnown(
      k => Object.fromEntries(Object.entries(k).map(([key, x]) => [key, mark(x, 'p')])) as typeof k
    );
    if (done.size > 0) onLinked();
    setMessage(
      failed.length > 0
        ? {
            kind: 'error',
            text: t(value ? 'someFailed' : 'someFailedUnlink', { count: failed.length }),
          }
        : { kind: 'ok', text: t(value ? 'linked' : 'unlinked', { count: done.size }) }
    );
  };

  const categoryItems = Object.fromEntries(categories.map(c => [`c:${c.id}`, c]));
  const productItems = Object.fromEntries((found ?? []).map(p => [`p:${p.id}`, p]));
  const allOn = (items: Record<string, Named>) =>
    Object.entries(items).every(([key, item]) => checked(key, item));

  const row = (key: string, x: Named, name: string) => {
    const note =
      edited[key] === false && x.sizeChartId === chartId ? t('pendingUnlink') : noteOf(x);
    return (
      <label key={key} className={rowClass}>
        <input
          type="checkbox"
          className="h-5 w-5 accent-primary"
          checked={checked(key, x)}
          onChange={event => stage({ [key]: x }, event.currentTarget.checked)}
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
        {categories.length > 1 && (
          <Button
            type="button"
            variant="link"
            size="sm"
            data-testid="select-all-categories"
            disabled={busy}
            onClick={() => stage(categoryItems, !allOn(categoryItems))}
          >
            {allOn(categoryItems) ? t('clearAll') : t('selectAll')}
          </Button>
        )}
        {categories.map(c => row(`c:${c.id}`, c, label(c)))}
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold text-foreground">{t('products')}</legend>
        <form
          className="flex gap-2"
          onSubmit={e => {
            e.preventDefault();
            void search(query.trim());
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
          <Button type="submit" variant="outline" size="md" disabled={busy || searching}>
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
        {(found ?? []).length > 1 && (
          <Button
            type="button"
            variant="link"
            size="sm"
            data-testid="select-all-products"
            disabled={busy}
            onClick={() => stage(productItems, !allOn(productItems))}
          >
            {allOn(productItems) ? t('clearAll') : t('selectAll')}
          </Button>
        )}
        {(found ?? []).map(p => row(`p:${p.id}`, p, `${label(p)}${p.sku ? ` (${p.sku})` : ''}`))}
        {found && resultPage.totalPages > 1 && (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || searching || resultPage.page <= 1}
              onClick={() => void search(resultPage.query, resultPage.page - 1)}
            >
              {t('previousPage')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || searching || resultPage.page >= resultPage.totalPages}
              onClick={() => void search(resultPage.query, resultPage.page + 1)}
            >
              {t('nextPage')}
            </Button>
          </div>
        )}
        {/* Staged edits stay visible when a search or page change replaces the results. */}
        {Object.keys(edited)
          .filter(k => k.startsWith('p:') && !productItems[k])
          .map(k => {
            const x = known[k];
            return x ? row(k, x, `${label(x)}${x.sku ? ` (${x.sku})` : ''}`) : null;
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
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          onClick={() => void link()}
          disabled={linkable.length === 0 || busy || searching}
          isLoading={busy}
        >
          {t('linkButton', { count: linkable.length })}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => void unlink()}
          disabled={unlinkable.length === 0 || busy || searching}
        >
          {t('removeLinkButton', { count: unlinkable.length })}
        </Button>
      </div>
    </div>
  );
}
