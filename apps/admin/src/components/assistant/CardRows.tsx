'use client';

/**
 * The rows of a change card, ONE component for the preview card, the confirm card and the "recent changes" list. A row whose value is a product
 * (the server's "which product" row) is drawn first as the product: photo when there is one, name, price now and variant. Every other row is the
 * before/after pair. Plain text only; a photo is shown only for an https or same-site address.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { useT } from '@/i18n/useT';
import type { PreviewRowData } from '@/lib/assistant';

/**
 * One value of a row, IN FULL: the card must show every character that will be written, so nothing is cut here (a long value scrolls inside its own box).
 * A value that carries both languages (`{ ar, en }`) is shown in the screen's language, so the same card reads the same in either one.
 */
export const show = (v: unknown, lang: 'ar' | 'en' = 'en'): string => {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v === 'object') {
    const o = v as { ar?: unknown; en?: unknown };
    const keys = Object.keys(o).sort().join();
    if (keys === 'ar,en' && typeof o.ar === 'string' && typeof o.en === 'string')
      return lang === 'ar' ? o.ar : o.en;
  }
  return JSON.stringify(v);
};
/** From this many rows the card scrolls inside itself and says how many rows it has. */
export const SCROLL_FROM = 12;

interface ProductSubjectData {
  kind: 'product';
  id: string;
  name: string;
  nameAr?: string | null;
  photo?: string | null;
  price?: string | null;
  variant?: { title: string; price?: string | null } | null;
  variantCount?: number;
}
const asSubject = (v: unknown): ProductSubjectData | null =>
  v &&
  typeof v === 'object' &&
  (v as { kind?: unknown }).kind === 'product' &&
  typeof (v as { name?: unknown }).name === 'string'
    ? (v as ProductSubjectData)
    : null;
const safeSrc = (u: unknown): string | null =>
  typeof u === 'string' && (u.startsWith('https://') || (u.startsWith('/') && !u.startsWith('//')))
    ? u
    : null;

function Subject({ s, showPrice }: { s: ProductSubjectData; showPrice: boolean }) {
  const t = useT('assistant');
  const lang = useLocale() === 'en' ? 'en' : 'ar';
  const [broken, setBroken] = useState(false);
  const photo = safeSrc(s.photo);
  const name = lang === 'ar' ? s.nameAr || s.name : s.name || s.nameAr || '';
  return (
    <li
      data-testid="card-product"
      className="grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-2.5 rounded-lg bg-muted/60 px-2.5 py-2"
    >
      {photo && !broken ? (
        <img
          src={photo}
          alt={name}
          loading="lazy"
          onError={() => setBroken(true)}
          className="h-12 w-12 rounded-md border border-border bg-white object-cover"
        />
      ) : (
        <span aria-hidden="true" className="h-12 w-12 rounded-md border border-border bg-muted" />
      )}
      <span className="grid min-w-0 gap-0.5">
        <span className="text-xs text-muted-foreground">{t('card.product')}</span>
        <span
          dir="auto"
          className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words font-medium"
        >
          {name}
        </span>
        {showPrice && s.price && (
          <span dir="auto" className="text-xs text-muted-foreground">
            {t('card.priceNow', { price: s.price })}
          </span>
        )}
        {s.variant ? (
          <span dir="auto" className="text-xs text-muted-foreground">
            {t('card.variant', { title: s.variant.title })}
            {showPrice && s.variant.price ? ` · ${s.variant.price}` : ''}
          </span>
        ) : s.variantCount ? (
          <span className="text-xs text-muted-foreground">
            {t('card.hasVariants', { count: s.variantCount })}
          </span>
        ) : null}
      </span>
    </li>
  );
}

/** `showPrice` is false in the recent-changes list: the price on the product row was read BEFORE the change, so it must not read as "now". */
export function CardRows({
  rows,
  showPrice = true,
}: {
  rows: PreviewRowData[];
  showPrice?: boolean;
}) {
  const t = useT('assistant');
  const lang = useLocale() === 'en' ? 'en' : 'ar';
  const subject = rows.map(r => asSubject(r.after)).find(Boolean) ?? null;
  const rest = rows.filter(r => !asSubject(r.after));
  const long = rest.length >= SCROLL_FROM;
  return (
    <ul
      className={
        long
          ? 'm-0 grid max-h-[28rem] list-none gap-1.5 overflow-y-auto overscroll-contain p-0 pe-1'
          : 'm-0 grid list-none gap-1.5 p-0'
      }
      {...(long ? { tabIndex: 0, 'aria-label': t('card.rowsCount', { count: rest.length }) } : {})}
    >
      {long && (
        <li
          data-testid="card-rows-count"
          className="sticky top-0 z-10 rounded-lg bg-background px-2.5 py-1 text-xs font-medium text-muted-foreground"
        >
          {t('card.rowsCount', { count: rest.length })}
        </li>
      )}
      {subject && <Subject s={subject} showPrice={showPrice} />}
      {rest.map((r, i) => (
        <li key={i} className="grid gap-0.5 rounded-lg bg-muted/60 px-2.5 py-1.5">
          <span className="text-xs text-muted-foreground">{r.label[lang]}</span>
          <span className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-2">
            <span className="text-xs text-muted-foreground">{t('card.before')}</span>
            <span
              dir="auto"
              className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words line-through decoration-muted-foreground/60"
            >
              {show(r.before, lang)}
            </span>
            <span className="text-xs text-muted-foreground">{t('card.after')}</span>
            <span
              dir="auto"
              className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words font-medium"
            >
              {show(r.after, lang)}
            </span>
          </span>
          {r.source === 'untrusted' && (
            <span className="text-xs text-muted-foreground">{t('card.untrusted')}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
